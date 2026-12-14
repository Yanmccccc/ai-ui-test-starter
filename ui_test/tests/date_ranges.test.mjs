import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  buildHtmlReport,
  buildSandboxScript,
  loadDateRanges,
  parseDateRanges,
  parseMarkdownCase,
  resolveDateRange,
} from "../scripts/run_cases.mjs";

const caseFile = (module) => path.resolve("ui_test/cases", module, "case.md");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const defaultDates = ["2026-10-01", "2026-10-14"];
const configuration = (overrides = {}) => ({ "默认范围": defaultDates, "模块覆盖": overrides });

test("默认范围、父模块继承和子模块覆盖不依赖配置顺序", () => {
  const ranges = parseDateRanges(configuration({
    "reports/monthly": ["2026-08-01", "2026-08-31"],
    "reports": ["2026-09-01", "2026-09-30"],
  }));
  for (const [module, source, start, end] of [
    ["products/list", "默认范围", ...defaultDates],
    ["reports/daily", "reports", "2026-09-01", "2026-09-30"],
    ["reports/monthly", "reports/monthly", "2026-08-01", "2026-08-31"],
    ["reports/monthly-extra", "reports", "2026-09-01", "2026-09-30"],
  ]) {
    const result = resolveDateRange(caseFile(module), ranges);
    assert.equal(result.source, source);
    assert.equal(result.startDate, start);
    assert.equal(result.endDate, end);
  }
});

test("同日起止和闰日按北京时间覆盖整天", () => {
  const range = resolveDateRange(caseFile("01-smoke"), parseDateRanges({ "默认范围": ["2024-02-29", "2024-02-29"] }));
  assert.equal(new Date(range.startTimestamp).toISOString(), "2024-02-28T16:00:00.000Z");
  assert.equal(new Date(range.endTimestamp).toISOString(), "2024-02-29T15:59:59.999Z");
  assert.equal(range.endTimestamp - range.startTimestamp, 86400000 - 1);
});

test("拦截无效日期、格式、颠倒范围与配置字段拼错", () => {
  for (const range of [
    ["2026-02-29", "2026-03-01"],
    ["2026-04-31", "2026-05-01"],
    ["2026-13-01", "2026-13-31"],
    ["2026-9-01", "2026-09-30"],
    [20261001, "2026-10-14"],
    ["2026-10-01"],
    ["2026-10-14", "2026-10-01"],
  ]) assert.throws(() => parseDateRanges({ "默认范围": range }));
  assert.throws(() => parseDateRanges({ "默认范围": defaultDates, "模块覆写": {} }), /未知字段/);
  assert.throws(() => parseDateRanges({ "默认范围": defaultDates, "模块覆盖": [] }), /JSON 对象/);
  assert.throws(() => parseDateRanges(configuration({ "../outside": defaultDates })), /模块路径无效/);
  assert.throws(() => parseDateRanges(configuration({ "reports/": defaultDates })), /模块路径无效/);
  assert.throws(() => parseDateRanges(configuration({ "reports": ["2026-09-31", "2026-10-01"] })), /无效日期/);
});

test("读取配置支持 BOM，并拒绝 JSON 错误和不存在的模块", (t) => {
  const file = path.join(os.tmpdir(), `ui-test-date-ranges-${randomUUID()}.json`);
  t.after(() => { if (fs.existsSync(file)) fs.unlinkSync(file); });
  assert.equal(loadDateRanges(file), null);
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify(configuration()), "utf8");
  assert.deepEqual(loadDateRanges(file)["默认范围"], defaultDates);
  fs.writeFileSync(file, "{", "utf8");
  assert.throws(() => loadDateRanges(file), /无法读取日期配置/);
  fs.writeFileSync(file, JSON.stringify(configuration({ "missing-module": defaultDates })), "utf8");
  assert.throws(() => loadDateRanges(file), /模块目录不存在/);
});


test("首页无需日期配置，日期字段缺失时阻塞", () => {
  const file = path.resolve("ui_test/cases/01-smoke/01_home.md");
  const home = parseMarkdownCase(fs.readFileSync(file, "utf8"), file);
  assert.doesNotThrow(() => buildSandboxScript(home, {}));
  assert.throws(() => buildSandboxScript({ caseFile: file, code: "console.log(TEST_CONTEXT.startDate);" }, {}), /缺少.*date_ranges\.local\.json/);
});

test("日期上下文可执行，HTML 包含实际范围及来源", async () => {
  const file = caseFile("reports/monthly");
  const dateRanges = parseDateRanges(configuration({ "reports/monthly": ["2024-02-29", "2024-02-29"] }));
  const parsed = { caseFile: file, code: 'UI_TEST.requireConfig(["startDate", "endDate"]); if (TEST_CONTEXT.startDate !== "2024-02-29" || TEST_CONTEXT.endTimestamp - TEST_CONTEXT.startTimestamp !== 86399999) throw new Error("日期注入错误");' };
  await new AsyncFunction("console", buildSandboxScript(parsed, { dateRanges }))({ log() {}, error() {} });
  const range = resolveDateRange(file, dateRanges);
  const html = buildHtmlReport({ startedAt: "2026-01-01", target: {}, total: 1, passed: 1, failed: 0, blocked: 0,
    results: [{ caseName: "日期筛选", status: "passed", message: "通过", durationMs: 0, screenshots: [], dateRange: range }] });
  assert.match(html, /2024-02-29 至 2024-02-29（reports\/monthly）/);
});
