# VSCode Dev Toolkit

合并了三个本地 VS Code 扩展的合集插件，提供以下功能：

1. **Go to Endpoint Definition** — Alt/Option 点击 `useEndpoint`/`fetchEndpoint` 的 URL 字符串参数，跳转到对应的 endpoint 类型定义。
2. **OpenAPI to TypeScript Converter** — 右键 OpenAPI 3.0 JSON 文件转换为 TypeScript 接口定义；状态栏按钮一键格式化 JSON 字符串。
3. **Component Prop Finder** — 在 TSX/JSX 组件标签上右键，查找同一导入来源的组件中指定属性等于指定值的所有引用。

## 功能说明

### 1. Go to Endpoint Definition

在 JavaScript/TypeScript 文件中，按住 `Alt`（macOS 通常为 `Option`）点击 `useEndpoint` 或 `fetchEndpoint` 的第一个 URL 字符串参数，可跳转到对应的 endpoint 类型定义。

插件会索引每个工作区目录中的：

- `**/contracts/**/*.{ts,tsx}`

endpoint 定义文件新增、修改或删除时，索引会自动更新。也可从命令面板执行 `Endpoint Definition: Rebuild Index` 手动重建索引。

打开多根工作区时，每个项目的索引相互隔离。跳转只会查找当前文件所属项目下的 endpoint 类型定义。

### 2. OpenAPI to TypeScript Converter

- 右键任意 OpenAPI 3.0 JSON 文件，选择 `Convert OpenAPI to TypeScript`，转换结果会在新编辑器标签页打开。
- 自动处理分页参数（`pageIndex`/`pageSize`/`lastId`）与响应数据格式。
- 移除 `lastId`、`isDeleted`、`syncVersion` 等不需要的字段。
- 状态栏「格式化JSON」按钮（任意编辑器均显示，包括 Untitled 文件）：格式化当前文件或选区中的 JSON 字符串，支持处理被引号包裹的转义 JSON。

### 3. Component Prop Finder

- 在 TSX/JSX 文件里把光标放到某个组件标签上，右键选择 `Find Same Imported Component by Prop`。
- 依次输入属性名和属性值，插件会扫描工作区并打开结果面板。
- 每一行是一个匹配引用的路径、行号和当前行预览，点击即可跳转。

匹配规则：

- 只扫描 `ts`、`tsx`、`js`、`jsx` 文件，跳过 `node_modules`、`dist`、`build`、`out`、`.git`。
- 当前组件必须是通过 `import` 引入的 JSX 组件（默认导入、命名导入、命名空间导入都会识别）。
- 属性值按源码文本匹配：`prop="value"` 输入 `value`；`prop={value}` 输入 `value`；`prop` 输入 `true`。
- 导入来源会先按 `tsconfig.json` 的 `baseUrl`/`paths` 和相对路径解析到真实文件；解析失败时退回到原始 import 字符串比较。

## 安装与调试

```bash
npm install
npm run compile
```

在 VS Code 中打开本项目，按 `F5` 启动 Extension Development Host（调试配置会自动将 `demo` 文件夹作为测试工作区打开）。

- **goToEndpoint**：在 `demo/index.tsx` 里 Alt/Option 点击 `"user/v1/login"`，跳转到 `demo/contracts/user.ts` 中的定义。
- **openapi**：准备一个 OpenAPI 3.0 JSON 文件右键转换；在任意编辑器（包括 Untitled 文件）中查看状态栏「格式化JSON」按钮。
- **componentPropFinder**：在任意 TSX/JSX 组件标签上右键运行命令。

## 测试

```bash
npm test
```

运行 endpoint 索引核心逻辑的单元测试（覆盖首个字符串参数识别、完整字面量范围、忽略其他函数/非首参/插值模板、endpoint 定义查找、多根工作区隔离）。

## 项目结构

```
src/
├── extension.ts                          # 统一入口，依次激活三个功能模块
├── goToEndpointDefinition/
│   ├── endpointIndex.ts                  # endpoint 索引与定位纯逻辑
│   └── register.ts                       # Definition Provider + 重建索引命令
├── openApiToTypescript/
│   ├── openAPITransformer.ts             # OpenAPI → TS 转换器
│   └── register.ts                       # 转换/格式化命令 + 状态栏
└── componentPropFinder/
    └── register.ts                       # 组件属性引用查找 + webview 结果面板
```

## 命令一览

| 命令 | 标题 | 触发方式 |
|------|------|----------|
| `goToEndpointDefinition.rebuildIndex` | Endpoint Definition: Rebuild Index | 命令面板 |
| `openapiToTypescript.convert` | Convert OpenAPI to TypeScript | 右键菜单（.json 文件） |
| `openapiToTypescript.formatJson` | Format JSON String | 状态栏按钮（任意编辑器） |
| `componentPropFinder.findReferences` | Find Same Imported Component by Prop | 右键菜单（TSX/JSX） |
