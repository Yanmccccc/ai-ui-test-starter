# AI UI Test Starter

面向 Codex、Claude 等 AI 编程助手的轻量 Web UI 回归测试工具。用 Markdown 同时保存人工描述、操作步骤、预期结果和 JavaScript，再通过固定版本 `dev-browser 0.2.9` 执行，生成本地测试报告和截图。

自然语言理解和用例编写由 AI 助手完成；执行器不调用大模型，也不自动把一句需求转换成代码。

## 能做什么

- 按单文件或目录执行 Markdown 用例，执行前校验固定结构和常见代码问题。
- 批量执行时复用浏览器页面和登录会话；单条用例仍应能独立运行。
- 输出逐步日志、通过/失败/阻塞状态、HTML 报告、JSON 汇总和截图。
- 从本地配置或环境变量读取站点与账号；日志替换已配置的账号和密码。
- 支持可选日期范围、非阻断检查、无头模式、慢速观察和 Docker。

代码规则检查属于辅助校验，不是针对恶意用例的安全隔离。只执行可信来源的代码；截图和页面内容不会自动脱敏。

## 快速开始

需要 Node.js 20+。运行浏览器测试前，安装固定版本工具：

```sh
npm install -g dev-browser@0.2.9
dev-browser install
node ui_test/scripts/run_cases.mjs --check-setup
```

没有 npm 运行时依赖，无需在本项目中先运行 `npm install`。先运行本地检查（不打开浏览器、不需要账号）：

```sh
npm run check
```

复制配置模板，填写你有权限测试的站点：

```sh
cp ui_test/config/ui_test.env.example ui_test/config/ui_test.env.local
```

PowerShell：

```powershell
Copy-Item ui_test/config/ui_test.env.example ui_test/config/ui_test.env.local
```

至少设置 `UI_TEST_BASE_URL`；需要登录时再设置 `UI_TEST_LOGIN_EMAIL` 和 `UI_TEST_LOGIN_PASSWORD`。`https://example.test` 是占位地址，必须替换。进程环境变量优先于本地文件。工具不会启动被测应用，也不会在目标不可达时切换到其他地址。

```sh
npm run ui:validate
npm run ui:test
node ui_test/scripts/run_cases.mjs ui_test/cases/01-smoke/01_home.md --headless
```

自带首页用例只验证基础加载行为。真实回归需要针对目标页面编写有意义的业务断言。

## 编写用例

只执行 `ui_test/cases/**/*.md`；`ui_test/examples/01_login_success.md` 是登录模板，复制到 cases 后需按真实页面调整定位器和断言。

每个用例包含四段：`人工描述`、`用户操作`、`用户期望`、`测试代码`。代码块使用 `javascript`。详细约定见 [TEST_CONVENTIONS.md](TEST_CONVENTIONS.md)，AI 助手流程见 [ui_test/SKILL.md](ui_test/SKILL.md)。

```javascript
UI_TEST.requireConfig(["baseUrl"]);
const page = await UI_TEST.getPage();
await page.goto(TEST_CONTEXT.baseUrl, { waitUntil: "domcontentloaded" });
if (!(await page.title()).trim()) throw new Error("页面标题为空");
```

可告诉 AI 助手：“为目标站点编写登录成功用例，先探索页面，使用配置中的专用测试账号，验证登录后的用户身份。”

## 运行时对象

- `TEST_CONTEXT`：`baseUrl`、`appBasePath`、`email`、`password`。
- `UI_TEST.getPage()`：获取 runner 管理的浏览器页面。
- `UI_TEST.step(message)`：记录步骤；启用慢速观察时自动在步骤间停顿。
- `UI_TEST.requireConfig(keys)`：缺少配置时将用例标为阻塞。
- `UI_TEST.screenshot(label)`：保存证据截图。
- `UI_TEST.recordCheck({ name, status, message })`：记录 `passed` 或 `warning` 的非阻断检查。告警不会使进程失败；关键断言应抛出错误。

代码运行于 dev-browser 的 QuickJS 环境，不是 Node.js。不要使用 `import`、`require`、`process`、`fs`、`fetch` 或 `WebSocket`；不要在用例中硬编码站点和凭据。

## 日期范围（可选）

复制 `ui_test/config/date_ranges.example.json` 为 `date_ranges.local.json`，填入 `默认范围`，可在 `模块覆盖` 中按相对 cases 的目录路径覆盖。子目录优先于父目录，覆盖目录必须存在。示例配置默认没有模块覆盖。

引用 `TEST_CONTEXT.startDate`、`endDate`、`startTimestamp` 或 `endTimestamp` 的用例必须提供日期配置。开始和结束时间按北京时间 UTC+08:00 计算，包含结束日整天；不会自动改成今天。

## 常用参数

```text
--validate-only           仅校验，不启动浏览器
--check-setup             检查 dev-browser 固定版本及可执行文件
--headless / --headed     无头或可见浏览器
--browser <name>          使用独立浏览器实例名称
--timeout <seconds>       单条脚本超时
--slow <milliseconds>     步骤间隔（0–3600 毫秒）
--connect <url|auto>      连接现有 Chrome 调试会话
--ignore-https-errors     仅在可信测试环境需要时使用
```

所有参数都传给 `node ui_test/scripts/run_cases.mjs <文件或目录>`。不要把凭据放入命令行、Markdown 或版本管理。

## 报告

每次执行生成 `ui_test/reports/<时间戳>_<目标>/`，包含 `summary.json`、`report.html`、日志以及按结果分类的截图。失败或阻塞时退出码为 1。日期范围和非阻断检查会写入报告。

报告可能包含站点地址、页面信息和业务数据；截图不会自动脱敏。Git 与 Docker 默认排除本地配置、浏览器状态和报告。添加新文件前仍需检查内容；忽略规则不能移除已经被 Git 跟踪的文件或历史。

## Docker

从仓库根目录构建，确保 `.dockerignore` 生效：

```sh
docker build -f ui_test/Dockerfile -t ai-ui-test-starter .
docker run --rm --env-file ui_test/config/ui_test.env.local ai-ui-test-starter
```

镜像不包含本地配置和运行报告。需要保留报告或使用日期范围时，通过目录挂载或只读文件挂载提供，避免把凭据写入镜像。

## 贡献与许可

采用 MIT 许可证，见 [LICENSE](LICENSE)。外部工具说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，贡献方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。`package.json` 中的 `private: true` 仅用于防止误发布到 npm，不影响公开 GitHub 仓库或 MIT 许可。

当前版本是通用起始工具，不包含公司业务用例、真实账号、环境配置或历史报告。
