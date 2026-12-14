---
name: ui-test
description: 将自然语言 UI 测试目标转换为 Markdown 用例，并通过固定版本 dev-browser 执行回归。
---

# UI 测试

先阅读根目录 `README.md` 和 `TEST_CONVENTIONS.md`。用户用自然语言描述测试目标，由 Agent 探索页面、编写用例；runner 不调用大模型。

## 工作流程

1. 判断已有用例、模块目录或全新场景，先搜索 `ui_test/cases/**/*.md`，避免重复创建。
2. 确认真实站点、角色、测试数据、成功与失败状态和清理范围。目标仅从本地配置或环境变量读取。
3. 选择器或路径未验证时，用 `dev-browser 0.2.9` 探索目标页面；先查 `dev-browser --help`，不猜测 API。
4. 编写四个固定段落：人工描述、用户操作、用户期望、测试代码。代码使用 `TEST_CONTEXT` 和 `UI_TEST.getPage()`。
5. 执行 `node ui_test/scripts/run_cases.mjs <文件或目录> --validate-only`。
6. 校验通过后，在用户授权范围内执行同一目标，返回实际状态及本地报告位置。

## 代码契约

- 用 `TEST_CONTEXT.baseUrl`、`appBasePath`、`email`、`password` 构造地址和填写凭据。
- 按需读取 `startDate`、`endDate`、`startTimestamp`、`endTimestamp` 和日期配置 `source`。
- 使用 `UI_TEST.step()`、`requireConfig()`、`screenshot()` 记录步骤与证据。
- `UI_TEST.recordCheck({ name, status, message })` 只支持非阻断 passed/warning；关键失败抛出错误。
- 禁止 import、require、process、fs、fetch、WebSocket 和硬编码凭据；运行环境是 QuickJS，不是 Node.js。
- 批量用例共享页面和认证状态；单条仍须独立运行。关闭自己创建的额外弹窗。

## 边界

不启动被测应用，不把不可达目标换成 localhost，不把凭据写入代码或命令行。使用专用测试账号，默认只生成本地报告，不修改外部跟踪系统或发送消息。截图和页面内容不会自动脱敏。

保留原用例意图；执行失败后先诊断，不为提高通过率放宽断言。不得声称执行了实际未执行的覆盖。
