import test from "node:test";
import assert from "node:assert/strict";
import { parseCheckResults } from "../scripts/check_results.mjs";
import { buildHtmlReport, buildSandboxScript } from "../scripts/run_cases.mjs";

test("检查标记仅接受结构正确的 passed/warning", () => {
  const valid = { name: "页面提示", status: "warning", message: "<script>提示</script>" };
  const output = ["[UI_TEST_CHECK] invalid", "[UI_TEST_CHECK] null", '[UI_TEST_CHECK] {"name":"x","status":"failed","message":"x"}', "[UI_TEST_CHECK] " + JSON.stringify(valid)].join("\n");
  assert.deepEqual(parseCheckResults(output), [valid]);
  const html = buildHtmlReport({ startedAt: "2026-01-01", target: {}, total: 1, passed: 1, failed: 0, blocked: 0,
    results: [{ caseName: "首页", status: "passed", message: "通过", checks: [valid], durationMs: 0, screenshots: [] }] });
  assert.match(html, /检查告警：1/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("非阻断检查保留告警，关键异常仍使包装脚本失败", async () => {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const lines = [];
  const logger = { log: (line) => lines.push(line), error: (line) => lines.push(line) };
  const parsed = { caseFile: "check.md", code: 'UI_TEST.recordCheck({name:"页面提示",status:"warning",message:"可继续"});' };
  await new AsyncFunction("console", buildSandboxScript(parsed, {}))(logger);
  assert.equal(parseCheckResults(lines.join("\n"))[0].status, "warning");
  assert.ok(lines.includes("[UI_TEST_RESULT] passed"));
  lines.length = 0;
  await assert.rejects(new AsyncFunction("console", buildSandboxScript({ ...parsed, code: 'throw new Error("关键断言失败");' }, {}))(logger), /关键断言失败/);
  assert.equal(lines.includes("[UI_TEST_RESULT] passed"), false);
});
