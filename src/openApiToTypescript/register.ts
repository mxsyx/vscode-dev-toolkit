import * as vscode from "vscode";
import { OpenAPITransformer } from "./openAPITransformer";

export function activate(context: vscode.ExtensionContext): void {
  const transformer = new OpenAPITransformer();

  // 原有的OpenAPI转换命令
  const convertCommand = vscode.commands.registerCommand(
    "openapiToTypescript.convert",
    async (uri: vscode.Uri) => {
      try {
        // 验证文件
        if (!uri || !uri.fsPath.endsWith(".json")) {
          vscode.window.showErrorMessage("请选择一个JSON文件");
          return;
        }

        // 读取文件内容
        const document = await vscode.workspace.openTextDocument(uri);
        const content = document.getText();

        // 验证是否为OpenAPI规范
        const openAPISpec = JSON.parse(content);
        if (!openAPISpec.openapi || !openAPISpec.openapi.startsWith("3.0")) {
          vscode.window.showErrorMessage("该文件不是OpenAPI 3.0规范");
          return;
        }

        // 转换OpenAPI为TypeScript
        const typescriptCode = transformer.transform(openAPISpec);

        // 创建新文档显示结果
        const newDocument = await vscode.workspace.openTextDocument({
          language: "typescript",
          content: typescriptCode,
        });

        await vscode.window.showTextDocument(newDocument, { preview: false });

        vscode.window.showInformationMessage("OpenAPI转换完成！");
      } catch (error) {
        vscode.window.showErrorMessage(
          `转换失败: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

  // 格式化JSON字符串的命令
  const formatJsonCommand = vscode.commands.registerCommand(
    "openapiToTypescript.formatJson",
    async () => {
      try {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
          vscode.window.showErrorMessage("没有打开的文件");
          return;
        }

        const document = editor.document;
        const selection = editor.selection;

        // 获取选中的文本或整个文档内容
        let textToFormat: string;
        if (selection.isEmpty) {
          textToFormat = document.getText();
        } else {
          textToFormat = document.getText(selection);
        }

        if (!textToFormat.trim()) {
          vscode.window.showErrorMessage("没有内容需要格式化");
          return;
        }

        // 尝试解析JSON字符串
        let jsonString = textToFormat.trim();

        // 处理被引号包裹的JSON字符串
        if (
          (jsonString.startsWith('"') && jsonString.endsWith('"')) ||
          (jsonString.startsWith("'") && jsonString.endsWith("'"))
        ) {
          // 移除外层引号并处理转义字符
          jsonString = jsonString
            .slice(1, -1)
            .replace(/\\"/g, '"')
            .replace(/\\'/g, "'")
            .replace(/\\\\/g, "\\")
            .replace(/\\n/g, "\n")
            .replace(/\\r/g, "\r")
            .replace(/\\t/g, "\t");
        }

        // 尝试解析JSON
        let parsedJson: any;
        try {
          parsedJson = JSON.parse(jsonString);
        } catch (parseError) {
          // 如果解析失败，尝试移除可能的转义字符
          try {
            parsedJson = JSON.parse(jsonString.replace(/\\"/g, '"'));
          } catch (secondError) {
            vscode.window.showErrorMessage("无效的JSON格式");
            return;
          }
        }

        // 格式化JSON
        const formattedJson = JSON.stringify(parsedJson, null, 2);

        // 应用格式化结果
        await editor.edit((editBuilder) => {
          if (selection.isEmpty) {
            const entireRange = new vscode.Range(
              document.positionAt(0),
              document.positionAt(document.getText().length),
            );
            editBuilder.replace(entireRange, formattedJson);
          } else {
            editBuilder.replace(selection, formattedJson);
          }
        });

        vscode.window.showInformationMessage("JSON格式化完成！");
      } catch (error) {
        vscode.window.showErrorMessage(
          `JSON格式化失败: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    },
  );

  // 状态栏按钮：仅在 JSON 编辑器中显示
  const statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  statusBarItem.text = "$(json) 格式化JSON";
  statusBarItem.tooltip = "格式化当前文件中的JSON字符串";
  statusBarItem.command = "openapiToTypescript.formatJson";

  const isJsonEditor = (editor: vscode.TextEditor | undefined): boolean =>
    editor?.document.languageId === "json";

  if (isJsonEditor(vscode.window.activeTextEditor)) {
    statusBarItem.show();
  }

  context.subscriptions.push(convertCommand);
  context.subscriptions.push(formatJsonCommand);
  context.subscriptions.push(statusBarItem);

  // 监听活动编辑器变化，只在 JSON 编辑器中显示按钮
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (isJsonEditor(editor)) {
        statusBarItem.show();
      } else {
        statusBarItem.hide();
      }
    }),
  );
}

export function deactivate(): void {
  // 由 context.subscriptions 自动 dispose。
}
