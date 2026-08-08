import * as vscode from "vscode";
import { activate as activateGoToEndpoint } from "./goToEndpointDefinition/register";
import { activate as activateOpenApi } from "./openApiToTypescript/register";
import {
  activate as activateComponentPropFinder,
  deactivate as deactivateComponentPropFinder,
} from "./componentPropFinder/register";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // 各模块隔离激活：单个模块抛错不影响其余模块注册。
  await safeActivate("goToEndpoint", () => activateGoToEndpoint(context));
  await safeActivate("openApi", () => activateOpenApi(context));
  await safeActivate("componentPropFinder", () =>
    activateComponentPropFinder(context),
  );
}

export function deactivate(): void {
  // componentPropFinder 的 deactivate 清理模块级 webview 状态。
  deactivateComponentPropFinder();
}

async function safeActivate(
  name: string,
  fn: () => void | Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`[vscode-dev-toolkit] ${name} activate failed:`, err);
  }
}
