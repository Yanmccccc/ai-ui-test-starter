# Agent 说明

默认使用中文沟通，只修改当前任务相关文件。不得提交账号、密码、Token、本地配置、运行报告、截图或浏览器 Profile。

## UI 自动化

1. 生成或执行 UI 用例前完整阅读 `ui_test/SKILL.md` 与 `TEST_CONVENTIONS.md`。
2. 可执行用例只存放在 `ui_test/cases/**/*.md`，examples 仅为模板。
3. 目标环境只读取 `ui_test/config/ui_test.env.local` 或进程环境变量；不自动启动被测系统，不替换不可达目标。
4. 尚未验证的定位器与流程，先用固定版本 `dev-browser 0.2.9` 探索真实页面，再补齐代码。
5. 入口为 `node ui_test/scripts/run_cases.mjs <文件或目录>`，执行前运行 `--validate-only`。
6. 默认只生成本地报告；修改外部系统、提交 Issue 或发送消息需用户另行授权。
7. 修改执行器后运行 `npm run check`，不得将未执行的浏览器回归报告为通过。
