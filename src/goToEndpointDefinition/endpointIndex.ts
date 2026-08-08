import type * as vscode from "vscode";

/**
 * 运行时 vscode API 的类型。不能用 `typeof vscode`，因为 vscode 是 `import type`
 * 绑定（仅在类型空间存在），`typeof X` 需要值表达式。`typeof import("vscode")` 是
 * 内联类型查询，不依赖任何值绑定，编译期擦除，运行时产物无 `require("vscode")`。
 */
type VscodeApi = typeof import("vscode");

const ENDPOINT_FILE_GLOBS = ["**/contracts/**/*.{ts,tsx}"];

interface EndpointLiteral {
  endpoint: string;
  start: number;
  end: number;
}

interface EndpointDefinition {
  endpoint: string;
  start: number;
  end: number;
}

interface IndexedEntry {
  endpoint: string;
  indexKey: string;
  location: vscode.Location;
}

/**
 * Finds a URL literal only when it is the first argument of useEndpoint or
 * fetchEndpoint and the cursor is on the literal's contents.
 */
export function getEndpointAtPosition(
  text: string,
  offset: number,
): EndpointLiteral | undefined {
  const literalPattern = /(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
  let match: RegExpExecArray | null;

  while ((match = literalPattern.exec(text))) {
    const valueStart = match.index + 1;
    const valueEnd = valueStart + match[2].length;
    if (offset < match.index || offset > valueEnd) {
      continue;
    }

    const before = text.slice(0, match.index);
    if (!/(?:^|[^\w$])(useEndpoint|fetchEndpoint)\s*\(\s*$/.test(before)) {
      return undefined;
    }

    if (match[1] === "`" && match[2].includes("${")) {
      return undefined;
    }

    return {
      endpoint: unescapeSimpleString(match[2]),
      start: match.index,
      end: literalPattern.lastIndex,
    };
  }

  return undefined;
}

export function findEndpointDefinitions(text: string): EndpointDefinition[] {
  const definitions: EndpointDefinition[] = [];
  const propertyPattern = /(["'])([^"'\\\r\n]+)\1\s*(?:\?|!)?\s*:/g;
  let match: RegExpExecArray | null;

  while ((match = propertyPattern.exec(text))) {
    const endpoint = match[2];
    if (!endpoint.includes("/")) {
      continue;
    }

    const start = match.index + 1;
    definitions.push({ endpoint, start, end: start + endpoint.length });
  }

  return definitions;
}

function unescapeSimpleString(value: string): string {
  return value.replace(/\\(["'`\\])/g, "$1");
}

export class EndpointIndex {
  private vscode: VscodeApi;
  private byEndpoint: Map<string, vscode.Location[]> = new Map();
  private byFile: Map<string, IndexedEntry[]> = new Map();
  private disposed = false;
  private rebuildSequence: Promise<void> = Promise.resolve();

  constructor(vscodeApi: VscodeApi) {
    this.vscode = vscodeApi;
  }

  rebuild(): Promise<void> {
    this.rebuildSequence = this.rebuildSequence.then(async () => {
      this.byEndpoint.clear();
      this.byFile.clear();

      const files = await this.findEndpointFiles();
      await Promise.all(files.map((uri) => this.indexFile(uri)));
    });
    return this.rebuildSequence;
  }

  watch(): vscode.Disposable[] {
    const watchersByFolder = new Map<string, vscode.Disposable[]>();
    const watchFolder = (folder: vscode.WorkspaceFolder) => {
      const disposables: vscode.Disposable[] = [];
      for (const glob of ENDPOINT_FILE_GLOBS) {
        const watcher = this.vscode.workspace.createFileSystemWatcher(
          new this.vscode.RelativePattern(folder, glob),
        );
        watcher.onDidCreate((uri) => this.queueIndexFile(uri));
        watcher.onDidChange((uri) => this.queueIndexFile(uri));
        watcher.onDidDelete((uri) => this.removeFile(uri));
        disposables.push(watcher);
      }
      watchersByFolder.set(folder.uri.toString(), disposables);
    };

    for (const folder of this.vscode.workspace.workspaceFolders ?? []) {
      watchFolder(folder);
    }

    const workspaceFoldersListener =
      this.vscode.workspace.onDidChangeWorkspaceFolders(async (event) => {
        for (const folder of event.removed) {
          const key = folder.uri.toString();
          for (const disposable of watchersByFolder.get(key) ?? []) {
            disposable.dispose();
          }
          watchersByFolder.delete(key);
          this.removeWorkspaceFolder(key);
        }
        for (const folder of event.added) {
          watchFolder(folder);
        }
        await this.rebuild();
      });

    return [
      {
        dispose() {
          workspaceFoldersListener.dispose();
          for (const watchers of watchersByFolder.values()) {
            for (const watcher of watchers) {
              watcher.dispose();
            }
          }
          watchersByFolder.clear();
        },
      },
    ];
  }

  get(endpoint: string, resource: vscode.Uri): vscode.Location[] | undefined {
    const folder = this.vscode.workspace.getWorkspaceFolder(resource);
    if (!folder) {
      return undefined;
    }
    return this.byEndpoint.get(
      scopedEndpointKey(folder.uri.toString(), endpoint),
    );
  }

  queueIndexFile(uri: vscode.Uri): void {
    this.rebuildSequence = this.rebuildSequence.then(() => this.indexFile(uri));
  }

  async indexFile(uri: vscode.Uri): Promise<void> {
    if (this.disposed) {
      return;
    }

    let bytes: Uint8Array;
    try {
      bytes = await this.vscode.workspace.fs.readFile(uri);
    } catch {
      this.removeFile(uri);
      return;
    }

    const folder = this.vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) {
      this.removeFile(uri);
      return;
    }

    this.removeFile(uri);
    const text = new TextDecoder("utf-8").decode(bytes);
    const entries = findEndpointDefinitions(text).map((definition) => {
      const location = new this.vscode.Location(
        uri,
        new this.vscode.Range(
          positionAt(text, definition.start, this.vscode),
          positionAt(text, definition.end, this.vscode),
        ),
      );
      return {
        endpoint: definition.endpoint,
        indexKey: scopedEndpointKey(folder.uri.toString(), definition.endpoint),
        location,
      };
    });

    this.byFile.set(uri.toString(), entries);
    for (const entry of entries) {
      const locations = this.byEndpoint.get(entry.indexKey) ?? [];
      locations.push(entry.location);
      this.byEndpoint.set(entry.indexKey, locations);
    }
  }

  removeFile(uri: vscode.Uri): void {
    const key = uri.toString();
    const entries = this.byFile.get(key);
    if (!entries) {
      return;
    }

    for (const entry of entries) {
      const locations = (this.byEndpoint.get(entry.indexKey) ?? []).filter(
        (location) => location.uri.toString() !== key,
      );
      if (locations.length) {
        this.byEndpoint.set(entry.indexKey, locations);
      } else {
        this.byEndpoint.delete(entry.indexKey);
      }
    }
    this.byFile.delete(key);
  }

  private async findEndpointFiles(): Promise<vscode.Uri[]> {
    const groups = await Promise.all(
      (this.vscode.workspace.workspaceFolders ?? []).flatMap((folder) =>
        ENDPOINT_FILE_GLOBS.map((glob) =>
          this.vscode.workspace.findFiles(
            new this.vscode.RelativePattern(folder, glob),
            "**/node_modules/**",
          ),
        ),
      ),
    );
    const unique = new Map<string, vscode.Uri>();
    for (const uri of groups.flat()) {
      unique.set(uri.toString(), uri);
    }
    return [...unique.values()];
  }

  private removeWorkspaceFolder(folderKey: string): void {
    for (const [fileKey, entries] of this.byFile) {
      if (
        entries.some((entry) => entry.indexKey.startsWith(`${folderKey}\0`))
      ) {
        this.removeFile({ toString: () => fileKey } as vscode.Uri);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.byEndpoint.clear();
    this.byFile.clear();
  }
}

export function scopedEndpointKey(folderKey: string, endpoint: string): string {
  return `${folderKey}\0${endpoint}`;
}

function positionAt(
  text: string,
  offset: number,
  vscodeApi: VscodeApi,
): vscode.Position {
  const before = text.slice(0, offset);
  const lines = before.split(/\r?\n/);
  const lastLine = lines[lines.length - 1];
  return new vscodeApi.Position(lines.length - 1, lastLine.length);
}
