import * as path from 'path'
import * as ts from 'typescript'
import * as vscode from 'vscode'

type ImportKind = 'default' | 'named' | 'namespace'

interface ComponentIdentity {
  kind: ImportKind
  sourceText: string
  resolvedSource?: string
  importedName?: string
  namespaceMember?: string
  displayName: string
}

interface ReferenceResult {
  uri: vscode.Uri
  line: number
  character: number
  preview: string
}

interface TsConfigInfo {
  baseUrl?: string
  paths: Array<{ prefix: string; suffix: string; targets: string[] }>
}

let resultPanel: vscode.WebviewPanel | undefined
let currentResults: ReferenceResult[] = []

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand('componentPropFinder.findReferences', runFindReferences),
  )
}

export function deactivate() {
  resultPanel = undefined
  currentResults = []
}

async function runFindReferences() {
  const editor = vscode.window.activeTextEditor
  if (!editor) {
    await vscode.window.showWarningMessage('请先打开一个 TSX/JSX 文件。')
    return
  }

  if (!['typescriptreact', 'javascriptreact'].includes(editor.document.languageId)) {
    await vscode.window.showWarningMessage('请在 TSX/JSX 文件里的组件标签上运行该命令。')
    return
  }

  const workspaceFolder = vscode.workspace.getWorkspaceFolder?.(editor.document.uri)
    ?? vscode.workspace.workspaceFolders?.[0]

  if (!workspaceFolder) {
    await vscode.window.showWarningMessage('请先打开一个工作区。')
    return
  }

  const sourceFile = createSourceFile(editor.document.fileName, editor.document.getText())
  const componentNode = findJsxElementAtOffset(sourceFile, editor.document.offsetAt(editor.selection.active))
  if (!componentNode) {
    await vscode.window.showWarningMessage('没有在当前光标位置找到 JSX 组件。请把光标放在组件标签上再右键。')
    return
  }

  const tsConfig = readTsConfig(workspaceFolder.uri.fsPath)
  const identity = getComponentIdentity(sourceFile, componentNode.tagName, editor.document.fileName, workspaceFolder.uri.fsPath, tsConfig)
  if (!identity) {
    await vscode.window.showWarningMessage('当前组件不是通过 import 引入的组件，无法按导入路径限定查找。')
    return
  }

  const propName = await vscode.window.showInputBox({
    prompt: `查找 ${identity.displayName} 上的属性名`,
    placeHolder: '例如 value、type、className',
    ignoreFocusOut: true,
    validateInput: (value) => value.trim() ? undefined : '请输入属性名',
  })
  if (!propName) return

  const initialValue = getAttributeValue(componentNode, propName.trim()) ?? ''
  const propValue = await vscode.window.showInputBox({
    prompt: `查找属性 ${propName.trim()} 的值`,
    placeHolder: '例如 primary、{activeTab}、true',
    value: initialValue,
    ignoreFocusOut: true,
  })
  if (propValue === undefined) return

  currentResults = await scanWorkspace(
    workspaceFolder,
    identity,
    propName.trim(),
    propValue.trim(),
    tsConfig,
  )

  showResultsPanel(identity, propName.trim(), propValue.trim(), workspaceFolder)
}

async function scanWorkspace(
  workspaceFolder: vscode.WorkspaceFolder,
  identity: ComponentIdentity,
  propName: string,
  propValue: string,
  tsConfig: TsConfigInfo,
): Promise<ReferenceResult[]> {
  const files = await vscode.workspace.findFiles(
    '**/*.{ts,tsx,js,jsx}',
    '**/{node_modules,dist,build,out,.git}/**',
  )
  const results: ReferenceResult[] = []

  for (const uri of files) {
    const document = await vscode.workspace.openTextDocument(uri)
    const sourceFile = createSourceFile(document.fileName, document.getText())
    const importedNames = getMatchingLocalNames(sourceFile, document.fileName, workspaceFolder.uri.fsPath, tsConfig, identity)
    if (!importedNames.identifiers.size && !importedNames.namespaces.size) continue

    visit(sourceFile, (node) => {
      if (!isOpeningLikeElement(node)) return
      if (!tagMatches(node.tagName, importedNames)) return

      const actualValue = getAttributeValue(node, propName)
      if (actualValue !== propValue) return

      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
      results.push({
        uri,
        line: pos.line,
        character: pos.character,
        preview: document.lineAt(pos.line).text.trim(),
      })
    })
  }

  return results.sort((a, b) => {
    const fileCompare = a.uri.fsPath.localeCompare(b.uri.fsPath)
    return fileCompare || a.line - b.line || a.character - b.character
  })
}

function createSourceFile(fileName: string, text: string): ts.SourceFile {
  const scriptKind = fileName.endsWith('.jsx') || fileName.endsWith('.js')
    ? ts.ScriptKind.JSX
    : ts.ScriptKind.TSX

  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind)
}

function findJsxElementAtOffset(sourceFile: ts.SourceFile, offset: number): ts.JsxOpeningLikeElement | undefined {
  let best: ts.JsxOpeningLikeElement | undefined

  visit(sourceFile, (node) => {
    if (!isOpeningLikeElement(node)) return

    const start = node.getStart(sourceFile)
    const end = node.end
    if (start <= offset && offset <= end) {
      if (!best || node.getWidth(sourceFile) < best.getWidth(sourceFile)) {
        best = node
      }
    }
  })

  return best
}

function isOpeningLikeElement(node: ts.Node): node is ts.JsxOpeningLikeElement {
  return ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)
}

function getComponentIdentity(
  sourceFile: ts.SourceFile,
  tagName: ts.JsxTagNameExpression,
  fileName: string,
  workspaceRoot: string,
  tsConfig: TsConfigInfo,
): ComponentIdentity | undefined {
  const tag = readTagName(tagName)
  if (!tag) return undefined

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue

    const sourceText = statement.moduleSpecifier.text
    const resolvedSource = resolveImportSource(sourceText, fileName, workspaceRoot, tsConfig)
    const clause = statement.importClause
    if (!clause) continue

    if (!tag.memberPath && clause.name?.text === tag.root) {
      return {
        kind: 'default',
        sourceText,
        resolvedSource,
        importedName: 'default',
        displayName: tag.root,
      }
    }

    const bindings = clause.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (element.name.text !== tag.root || tag.memberPath) continue

        return {
          kind: 'named',
          sourceText,
          resolvedSource,
          importedName: element.propertyName?.text ?? element.name.text,
          displayName: tag.root,
        }
      }
    }

    if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === tag.root && tag.memberPath) {
      return {
        kind: 'namespace',
        sourceText,
        resolvedSource,
        namespaceMember: tag.memberPath,
        displayName: `${tag.root}.${tag.memberPath}`,
      }
    }
  }

  return undefined
}

function getMatchingLocalNames(
  sourceFile: ts.SourceFile,
  fileName: string,
  workspaceRoot: string,
  tsConfig: TsConfigInfo,
  identity: ComponentIdentity,
): { identifiers: Set<string>; namespaces: Map<string, Set<string>> } {
  const identifiers = new Set<string>()
  const namespaces = new Map<string, Set<string>>()

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    if (!isSameImportSource(statement.moduleSpecifier.text, fileName, workspaceRoot, tsConfig, identity)) continue

    const clause = statement.importClause
    if (!clause) continue

    if (identity.kind === 'default' && clause.name) {
      identifiers.add(clause.name.text)
    }

    const bindings = clause.namedBindings
    if (identity.kind === 'named' && bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const importedName = element.propertyName?.text ?? element.name.text
        if (importedName === identity.importedName) {
          identifiers.add(element.name.text)
        }
      }
    }

    if (identity.kind === 'namespace' && bindings && ts.isNamespaceImport(bindings) && identity.namespaceMember) {
      const members = namespaces.get(bindings.name.text) ?? new Set<string>()
      members.add(identity.namespaceMember)
      namespaces.set(bindings.name.text, members)
    }
  }

  return { identifiers, namespaces }
}

function tagMatches(
  tagName: ts.JsxTagNameExpression,
  importedNames: { identifiers: Set<string>; namespaces: Map<string, Set<string>> },
): boolean {
  const tag = readTagName(tagName)
  if (!tag) return false

  if (!tag.memberPath) {
    return importedNames.identifiers.has(tag.root)
  }

  return importedNames.namespaces.get(tag.root)?.has(tag.memberPath) ?? false
}

function readTagName(tagName: ts.JsxTagNameExpression): { root: string; memberPath?: string } | undefined {
  if (ts.isIdentifier(tagName)) {
    return { root: tagName.text }
  }

  if (ts.isPropertyAccessExpression(tagName)) {
    const parts: string[] = []
    let current: ts.Expression = tagName
    while (ts.isPropertyAccessExpression(current)) {
      parts.unshift(current.name.text)
      current = current.expression
    }

    if (ts.isIdentifier(current)) {
      return { root: current.text, memberPath: parts.join('.') }
    }
  }

  return undefined
}

function getAttributeValue(node: ts.JsxOpeningLikeElement, propName: string): string | undefined {
  for (const attribute of node.attributes.properties) {
    if (!ts.isJsxAttribute(attribute) || !ts.isIdentifier(attribute.name) || attribute.name.text !== propName) continue
    if (!attribute.initializer) return 'true'

    if (ts.isStringLiteral(attribute.initializer)) {
      return attribute.initializer.text
    }

    if (ts.isJsxExpression(attribute.initializer)) {
      return attribute.initializer.expression
        ? attribute.initializer.expression.getText()
        : ''
    }
  }

  return undefined
}

function readTsConfig(workspaceRoot: string): TsConfigInfo {
  const configPath = path.join(workspaceRoot, 'tsconfig.json')
  const rawConfig = ts.sys.readFile(configPath)
  if (!rawConfig) return { paths: [] }

  try {
    const parsed = ts.parseConfigFileTextToJson(configPath, rawConfig)
    const options = parsed.config?.compilerOptions ?? {}
    const baseUrl = options.baseUrl ? path.resolve(workspaceRoot, options.baseUrl) : workspaceRoot
    const paths = Object.entries(options.paths ?? {}).flatMap(([pattern, targets]) => {
      if (!Array.isArray(targets)) return []
      const starIndex = pattern.indexOf('*')
      return [{
        prefix: starIndex >= 0 ? pattern.slice(0, starIndex) : pattern,
        suffix: starIndex >= 0 ? pattern.slice(starIndex + 1) : '',
        targets: targets.filter((target): target is string => typeof target === 'string'),
      }]
    })

    return { baseUrl, paths }
  } catch {
    return { paths: [] }
  }
}

function isSameImportSource(
  sourceText: string,
  fileName: string,
  workspaceRoot: string,
  tsConfig: TsConfigInfo,
  identity: ComponentIdentity,
): boolean {
  const resolvedSource = resolveImportSource(sourceText, fileName, workspaceRoot, tsConfig)
  if (identity.resolvedSource && resolvedSource) {
    return normalizePath(identity.resolvedSource) === normalizePath(resolvedSource)
  }

  return identity.sourceText === sourceText
}

function resolveImportSource(
  sourceText: string,
  importerFileName: string,
  workspaceRoot: string,
  tsConfig: TsConfigInfo,
): string | undefined {
  const candidates = getImportCandidates(sourceText, importerFileName, workspaceRoot, tsConfig)
  for (const candidate of candidates) {
    const resolved = resolveFileCandidate(candidate)
    if (resolved) return resolved
  }

  return undefined
}

function getImportCandidates(
  sourceText: string,
  importerFileName: string,
  workspaceRoot: string,
  tsConfig: TsConfigInfo,
): string[] {
  if (sourceText.startsWith('.')) {
    return [path.resolve(path.dirname(importerFileName), sourceText)]
  }

  const pathCandidates: string[] = []
  for (const rule of tsConfig.paths) {
    if (!sourceText.startsWith(rule.prefix) || !sourceText.endsWith(rule.suffix)) continue

    const matched = sourceText.slice(rule.prefix.length, sourceText.length - rule.suffix.length)
    for (const target of rule.targets) {
      pathCandidates.push(path.resolve(tsConfig.baseUrl ?? workspaceRoot, target.replace('*', matched)))
    }
  }

  if (pathCandidates.length) return pathCandidates
  return [path.resolve(tsConfig.baseUrl ?? workspaceRoot, sourceText)]
}

function resolveFileCandidate(candidate: string): string | undefined {
  const extensions = ['', '.tsx', '.ts', '.jsx', '.js']

  for (const extension of extensions) {
    const filePath = candidate + extension
    if (ts.sys.fileExists(filePath)) return filePath
  }

  for (const extension of ['.tsx', '.ts', '.jsx', '.js']) {
    const indexPath = path.join(candidate, `index${extension}`)
    if (ts.sys.fileExists(indexPath)) return indexPath
  }

  return undefined
}

function showResultsPanel(
  identity: ComponentIdentity,
  propName: string,
  propValue: string,
  workspaceFolder: vscode.WorkspaceFolder,
) {
  if (!resultPanel) {
    resultPanel = vscode.window.createWebviewPanel(
      'componentPropFinder.results',
      'Component Prop References',
      vscode.ViewColumn.Beside,
      { enableScripts: true },
    )

    resultPanel.onDidDispose(() => {
      resultPanel = undefined
      currentResults = []
    })

    resultPanel.webview.onDidReceiveMessage(async (message) => {
      if (!isOpenMessage(message)) return
      const result = currentResults[message.index]
      if (!result) return

      const document = await vscode.workspace.openTextDocument(result.uri)
      const position = new vscode.Position(result.line, result.character)
      await vscode.window.showTextDocument(document, {
        preview: false,
        selection: new vscode.Range(position, position),
      })
    })
  } else {
    resultPanel.reveal(vscode.ViewColumn.Beside)
  }

  resultPanel.webview.html = renderResultsHtml(identity, propName, propValue, workspaceFolder)
}

function renderResultsHtml(
  identity: ComponentIdentity,
  propName: string,
  propValue: string,
  workspaceFolder: vscode.WorkspaceFolder,
): string {
  const rows = currentResults.map((result, index) => {
    const relativePath = escapeHtml(vscode.workspace.asRelativePath(result.uri, false))
    const preview = escapeHtml(result.preview)
    return `
      <button class="row" data-index="${index}">
        <span class="location">${relativePath}:${result.line + 1}:${result.character + 1}</span>
        <span class="preview">${preview}</span>
      </button>
    `
  }).join('')

  const source = escapeHtml(identity.resolvedSource
    ? path.relative(workspaceFolder.uri.fsPath, identity.resolvedSource)
    : identity.sourceText)

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body {
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      font-family: var(--vscode-font-family);
      margin: 0;
      padding: 16px;
    }
    header {
      border-bottom: 1px solid var(--vscode-panel-border);
      margin-bottom: 12px;
      padding-bottom: 12px;
    }
    h1 {
      font-size: 16px;
      font-weight: 600;
      margin: 0 0 8px;
    }
    .meta {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      line-height: 1.6;
    }
    .empty {
      color: var(--vscode-descriptionForeground);
      padding: 16px 0;
    }
    .row {
      align-items: flex-start;
      background: transparent;
      border: 0;
      border-bottom: 1px solid var(--vscode-panel-border);
      color: inherit;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      font: inherit;
      gap: 4px;
      padding: 9px 0;
      text-align: left;
      width: 100%;
    }
    .row:hover {
      background: var(--vscode-list-hoverBackground);
    }
    .location {
      color: var(--vscode-textLink-foreground);
      font-family: var(--vscode-editor-font-family);
      font-size: 12px;
    }
    .preview {
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      font-size: 12px;
      overflow-wrap: anywhere;
    }
  </style>
</head>
<body>
  <header>
    <h1>${currentResults.length} 个匹配引用</h1>
    <div class="meta">组件：${escapeHtml(identity.displayName)}</div>
    <div class="meta">导入：${source}</div>
    <div class="meta">属性：${escapeHtml(propName)} = ${escapeHtml(propValue)}</div>
  </header>
  <main>${rows || '<div class="empty">没有找到匹配引用。</div>'}</main>
  <script>
    const vscode = acquireVsCodeApi();
    document.addEventListener('click', (event) => {
      const row = event.target.closest('.row');
      if (!row) return;
      vscode.postMessage({ type: 'open', index: Number(row.dataset.index) });
    });
  </script>
</body>
</html>`
}

function isOpenMessage(message: unknown): message is { type: 'open'; index: number } {
  return typeof message === 'object'
    && message !== null
    && (message as { type?: unknown }).type === 'open'
    && typeof (message as { index?: unknown }).index === 'number'
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function normalizePath(filePath: string): string {
  return path.normalize(filePath).replace(/\\/g, '/')
}

function visit(node: ts.Node, callback: (node: ts.Node) => void) {
  callback(node)
  ts.forEachChild(node, (child) => visit(child, callback))
}
