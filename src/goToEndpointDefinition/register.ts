import * as vscode from "vscode";
import { EndpointIndex, getEndpointAtPosition } from "./endpointIndex";

export function activate(context: vscode.ExtensionContext): void {
  const index = new EndpointIndex(vscode);
  // 不阻塞扩展激活：索引建好前 get() 返回 undefined（DefinitionProvider 返回 undefined，
  // 不崩溃），建好后自动生效。
  void index.rebuild().catch((err) =>
    console.error("[vscode-dev-toolkit] endpoint index rebuild failed:", err),
  );

  const selector: vscode.DocumentFilter[] = [
    { language: "javascript", scheme: "file" },
    { language: "javascriptreact", scheme: "file" },
    { language: "typescript", scheme: "file" },
    { language: "typescriptreact", scheme: "file" },
  ];

  context.subscriptions.push(
    vscode.languages.registerDefinitionProvider(selector, {
      provideDefinition(document, position) {
        const endpointLiteral = getEndpointAtPosition(
          document.getText(),
          document.offsetAt(position),
        );
        if (!endpointLiteral) {
          return undefined;
        }

        const originSelectionRange = new vscode.Range(
          document.positionAt(endpointLiteral.start),
          document.positionAt(endpointLiteral.end),
        );

        return index
          .get(endpointLiteral.endpoint, document.uri)
          ?.map((location) => ({
            originSelectionRange,
            targetUri: location.uri,
            targetRange: location.range,
            targetSelectionRange: location.range,
          }));
      },
    }),
    vscode.commands.registerCommand(
      "goToEndpointDefinition.rebuildIndex",
      async () => {
        await index.rebuild();
        vscode.window.showInformationMessage(
          "Endpoint definition index rebuilt.",
        );
      },
    ),
    ...index.watch(),
    index,
  );
}

export function deactivate(): void {
  // 由 context.subscriptions 自动 dispose。
}
