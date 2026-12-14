import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildHtmlReport,
  buildSandboxScript,
  parseArgs,
  parseMarkdownCase,
  redactText,
  resolveCases,
  spawnWithInput,
  validateCaseSource,
} from "../scripts/run_cases.mjs";

const VALID_MARKDOWN = `# 首页可访问

## 人工描述

打开首页并验证标题。

## 用户操作

1. 打开首页。

## 用户期望

1. 页面显示产品标题。

## 测试代码

\`\`\`javascript
UI_TEST.requireConfig(["baseUrl"]);
const page = await UI_TEST.getPage();
await page.goto(TEST_CONTEXT.baseUrl, { waitUntil: "domcontentloaded" });
const title = await page.title();
if (!title) throw new Error("页面标题为空");
\`\`\`
`;

test("解析固定四段式 Markdown", () => {
  const parsed = parseMarkdownCase(VALID_MARKDOWN, "home.md");
  assert.equal(parsed.title, "首页可访问");
  assert.match(parsed.sections["用户操作"], /打开首页/);
  assert.match(parsed.code, /UI_TEST\.getPage/);
  assert.deepEqual(validateCaseSource(parsed), []);
});

test("空代码或占位代码会被阻塞", () => {
  const markdown = VALID_MARKDOWN.replace(
    /UI_TEST\.requireConfig[\s\S]*?页面标题为空"\);/,
    "// TODO: 待回填",
  );
  const issues = validateCaseSource(parseMarkdownCase(markdown, "placeholder.md"));
  assert.ok(issues.some((issue) => issue.includes("占位")));
});

test("禁止 Node API、硬编码 URL 和直接 browser 页面管理", () => {
  const markdown = VALID_MARKDOWN.replace(
    /UI_TEST\.requireConfig[\s\S]*?页面标题为空"\);/,
    `import fs from "node:fs";
const page = await browser.getPage("bad");
await page.goto("https://hard-coded.example");
console.log(process.env.PASSWORD);
throw new Error("bad");`,
  );
  const issues = validateCaseSource(parseMarkdownCase(markdown, "bad.md"));
  assert.ok(issues.some((issue) => issue.includes("禁止 import")));
  assert.ok(issues.some((issue) => issue.includes("禁止 process")));
  assert.ok(issues.some((issue) => issue.includes("硬编码")));
  assert.ok(issues.some((issue) => issue.includes("不要直接调用")));
});

test("sandbox 包装器注入上下文并保证页面回收", () => {
  const parsed = parseMarkdownCase(VALID_MARKDOWN, path.join(process.cwd(), "ui_test", "cases", "home.md"));
  const script = buildSandboxScript(parsed, {
    baseUrl: "https://test.example",
    appBasePath: "/app",
    email: "user@example.test",
    password: "secret-password",
  });
  assert.match(script, /const TEST_CONTEXT/);
  assert.match(script, /browser\.getPage/);
  assert.match(script, /browser\.closePage/);
  assert.match(script, /const __UI_TEST_CLOSE_PAGE = true/);
  assert.match(script, /\[UI_TEST_SCREENSHOT\]/);
});

test("共享会话使用同一个页面且单条脚本不提前关闭", () => {
  const parsed = parseMarkdownCase(VALID_MARKDOWN, path.join(process.cwd(), "ui_test", "cases", "home.md"));
  const script = buildSandboxScript(
    parsed,
    {
      baseUrl: "https://test.example",
      appBasePath: "/app",
      email: "user@example.test",
      password: "secret-password",
    },
    { pageName: "suite-shared-page", closePage: false },
  );
  assert.match(script, /const __UI_TEST_PAGE_NAME = "suite-shared-page"/);
  assert.match(script, /const __UI_TEST_CLOSE_PAGE = false/);
});

test("日志脱敏替换账号和密码", () => {
  const output = redactText("login user@example.test with secret-password", {
    email: "user@example.test",
    password: "secret-password",
  });
  assert.equal(output, "login [REDACTED] with [REDACTED]");
});

test("进程结束前输出完整行，跨块中文和密码正确解码并脱敏", async () => {
  const lines = [];
  let finished = false;
  const script = `
    const bytes = Buffer.from("[UI_TEST_STEP] 登录 secret-password\\n");
    const split = Buffer.byteLength("[UI_TEST_STEP] ") + 1;
    process.stdout.write(bytes.subarray(0, split));
    setTimeout(() => {
      process.stdout.write(bytes.subarray(split, bytes.length - 6));
      setTimeout(() => {
        process.stdout.write(bytes.subarray(bytes.length - 6));
        process.stderr.write("[UI_TEST_ERROR] 尾行");
      }, 30);
    }, 30);
    setTimeout(() => {}, 150);
  `;
  const result = await spawnWithInput(process.execPath, ["-e", script], "", 5000, (line) => {
    assert.equal(finished, false);
    lines.push(redactText(line, { password: "secret-password" }));
  });
  finished = true;
  assert.equal(result.code, 0);
  assert.deepEqual(lines, ["[UI_TEST_STEP] 登录 [REDACTED]", "[UI_TEST_ERROR] 尾行"]);
  assert.match(result.stdout, /登录 secret-password/);
});

test("命令行参数支持新版 dev-browser 模式", () => {
  assert.deepEqual(
    parseArgs(["ui_test/cases", "--headless", "--browser", "project-a", "--timeout", "120", "--connect"]),
    {
      target: "ui_test/cases",
      headless: true,
      browser: "project-a",
      timeout: "120",
      connect: "auto",
      slow: "",
      ignoreHttpsErrors: undefined,
      validateOnly: false,
      checkSetup: false,
    },
  );
});

test("命令行参数支持 --slow 慢速观察模式", () => {
  assert.equal(parseArgs(["ui_test/cases", "--slow", "800"]).slow, "800");
  assert.throws(() => parseArgs(["ui_test/cases", "--slow"]), /缺少参数/);
});

test("HTML 报告转义不可信文本", () => {
  const html = buildHtmlReport({
    startedAt: "2026-08-25T00:00:00Z",
    target: { baseUrl: "https://example.test", appBasePath: "/" },
    total: 1,
    passed: 0,
    failed: 1,
    blocked: 0,
    results: [
      {
        caseName: "<script>alert(1)</script>",
        status: "failed",
        message: "<b>bad</b>",
        durationMs: 10,
        screenshots: [],
        logFile: "logs/test.log",
      },
    ],
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;/);
});

test("只允许执行 cases 目录内文件", () => {
  assert.throws(() => resolveCases("ui_test/examples/01_login_success.md"), /只允许执行/);
});

test("仓库自带登录示例符合代码契约", () => {
  const exampleFile = path.resolve("ui_test/examples/01_login_success.md");
  const parsed = parseMarkdownCase(fs.readFileSync(exampleFile, "utf8"), exampleFile);
  assert.deepEqual(validateCaseSource(parsed), []);
});
