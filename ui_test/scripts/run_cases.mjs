#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseCheckResults } from "./check_results.mjs";

export const EXPECTED_DEV_BROWSER_VERSION = "0.2.9";

const SCRIPT_FILE = fileURLToPath(import.meta.url);
const PROJECT_ROOT = path.resolve(path.dirname(SCRIPT_FILE), "..", "..");
const CASES_ROOT = path.join(PROJECT_ROOT, "ui_test", "cases");
const DATE_RANGES_FILE = path.join(PROJECT_ROOT, "ui_test", "config", "date_ranges.local.json");
const DEFAULT_REPORT_ROOT = path.join(PROJECT_ROOT, "ui_test", "reports");
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const PLACEHOLDER_PATTERN = /待回填|待生成|TODO|首次执行后生成|由\s*AI\s*补充/i;
const REQUIRED_SECTIONS = ["人工描述", "用户操作", "用户期望", "测试代码"];

function parseBoolean(value, fallback = false) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized) return fallback;
  return ["1", "true", "yes", "on"].includes(normalized);
}

function parsePositiveInteger(value, fallback, name, minimum = 1) {
  const text = String(value ?? "").trim();
  if (!text) return fallback;
  const number = Number(text);
  if (!Number.isInteger(number) || number < minimum || number > 3600) {
    throw new Error(`${name} 必须是 ${minimum} 到 3600 之间的整数`);
  }
  return number;
}

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const values = {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

export function parseArgs(argv) {
  const result = {
    target: "",
    headless: undefined,
    browser: "",
    timeout: "",
    connect: "",
    slow: "",
    ignoreHttpsErrors: undefined,
    validateOnly: false,
    checkSetup: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      if (result.target) throw new Error(`无法识别的额外参数：${token}`);
      result.target = token;
      continue;
    }

    if (token === "--headless") {
      result.headless = true;
    } else if (token === "--headed") {
      result.headless = false;
    } else if (token === "--ignore-https-errors") {
      result.ignoreHttpsErrors = true;
    } else if (token === "--validate-only") {
      result.validateOnly = true;
    } else if (token === "--check-setup") {
      result.checkSetup = true;
    } else if (token === "--browser" || token === "--timeout" || token === "--slow") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${token} 缺少参数`);
      if (token === "--browser") result.browser = value;
      if (token === "--timeout") result.timeout = value;
      if (token === "--slow") result.slow = value;
      index += 1;
    } else if (token === "--connect") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        result.connect = "auto";
      } else {
        result.connect = value;
        index += 1;
      }
    } else if (token.startsWith("--connect=")) {
      result.connect = token.slice("--connect=".length) || "auto";
    } else {
      throw new Error(`无法识别的参数：${token}`);
    }
  }

  return result;
}

function validateHttpUrl(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} 不是有效 URL：${value}`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error(`${name} 只允许 http 或 https：${value}`);
  }
  return value.replace(/\/+$/, "");
}

function validateConnectValue(value) {
  if (!value || value === "auto") return value;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`UI_TEST_CONNECT_URL 不是有效 URL：${value}`);
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
    throw new Error(`UI_TEST_CONNECT_URL 协议不受支持：${value}`);
  }
  return value;
}

export function parseDateRanges(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("日期配置必须是 JSON 对象");
  }
  const unknownKeys = Object.keys(value).filter((key) => !["默认范围", "模块覆盖"].includes(key));
  if (unknownKeys.length) throw new Error(`日期配置包含未知字段：${unknownKeys.join("、")}`);
  const validateRange = (range, label) => {
    if (!Array.isArray(range) || range.length !== 2) {
      throw new Error(`${label} 必须填写 [开始日期, 结束日期]`);
    }
    for (const date of range) {
      const milliseconds = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? Date.parse(`${date}T00:00:00Z`)
        : NaN;
      if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== date) {
        throw new Error(`${label} 包含无效日期；请使用 YYYY-MM-DD`);
      }
    }
    if (range[0] > range[1]) throw new Error(`${label} 开始日期不能晚于结束日期`);
    return [...range];
  };
  const defaultRange = validateRange(value["默认范围"], "默认范围");
  const overrides = value["模块覆盖"] ?? {};
  if (typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new Error("模块覆盖必须是 JSON 对象");
  }
  const entries = Object.entries(overrides).map(([module, range]) => {
    if (!module || module.split("/").some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))) {
      throw new Error(`模块路径无效：${module}；请使用相对 cases 目录的路径和 / 分隔符`);
    }
    return [module, validateRange(range, `模块 ${module}`)];
  });
  return { "默认范围": defaultRange, "模块覆盖": Object.fromEntries(entries) };
}

export function loadDateRanges(filePath = DATE_RANGES_FILE) {
  if (!fs.existsSync(filePath)) return null;
  let value;
  try {
    value = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`无法读取日期配置 ${filePath}：${error.message}`);
  }
  const ranges = parseDateRanges(value);
  for (const module of Object.keys(ranges["模块覆盖"])) {
    const directory = path.join(CASES_ROOT, ...module.split("/"));
    if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
      throw new Error(`日期配置中的模块目录不存在：${module}`);
    }
  }
  return ranges;
}

export function resolveDateRange(caseFile, ranges) {
  if (!ranges) return null;
  const module = path.relative(CASES_ROOT, path.dirname(caseFile)).split(path.sep).join("/");
  let source = "默认范围";
  let range = ranges["默认范围"];
  const parts = module.split("/");
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const candidate = parts.slice(0, depth).join("/");
    if (Object.hasOwn(ranges["模块覆盖"], candidate)) {
      source = candidate;
      range = ranges["模块覆盖"][candidate];
    }
  }
  return {
    startDate: range[0],
    endDate: range[1],
    // 按北京时间计算日期范围，避免运行机器的时区改变请求范围。
    startTimestamp: Date.parse(`${range[0]}T00:00:00+08:00`),
    endTimestamp: Date.parse(`${range[1]}T23:59:59.999+08:00`),
    source,
  };
}

function caseDateRange(parsedCase, ranges) {
  if (!/\bTEST_CONTEXT\.(?:startDate|endDate|startTimestamp|endTimestamp)\b/.test(parsedCase.code)) return null;
  const range = resolveDateRange(parsedCase.caseFile, ranges);
  if (!range) throw new Error("缺少 ui_test/config/date_ranges.local.json；请复制 date_ranges.example.json 并填写日期");
  return range;
}

export function loadConfig(args, { requireTarget = true, dateRanges } = {}) {
  const configDir = path.join(PROJECT_ROOT, "ui_test", "config");
  const localFile = readEnvFile(path.join(configDir, "ui_test.env.local"));
  const env = { ...localFile, ...process.env };
  const rawBaseUrl = String(env.UI_TEST_BASE_URL || "").trim();

  if (requireTarget && !rawBaseUrl) {
    throw new Error(
      "缺少 UI_TEST_BASE_URL。请配置 ui_test/config/ui_test.env.local；runner 不会自动切换到 localhost。",
    );
  }

  const baseUrl = rawBaseUrl ? validateHttpUrl(rawBaseUrl, "UI_TEST_BASE_URL") : "";
  const appBasePathRaw = String(env.UI_TEST_APP_BASE_PATH || "/").trim() || "/";
  const appBasePath = appBasePathRaw.startsWith("/") ? appBasePathRaw : `/${appBasePathRaw}`;
  const browserName = String(args.browser || env.UI_TEST_BROWSER_NAME || "ai-ui-test").trim();
  if (!/^[A-Za-z0-9._-]+$/.test(browserName)) {
    throw new Error("UI_TEST_BROWSER_NAME 只允许字母、数字、点、下划线和短横线");
  }

  const idleTimeout = String(env.UI_TEST_IDLE_TIMEOUT || "5m").trim();
  if (!/^(?:0|\d+(?:ms|s|m|h)?)$/.test(idleTimeout)) {
    throw new Error("UI_TEST_IDLE_TIMEOUT 必须是 0、毫秒数或 30s/5m/1h 形式");
  }

  const reportRootRaw = String(env.UI_TEST_REPORT_ROOT || DEFAULT_REPORT_ROOT).trim();
  const reportRoot = path.isAbsolute(reportRootRaw)
    ? reportRootRaw
    : path.resolve(PROJECT_ROOT, reportRootRaw);

  return {
    command: String(env.UI_TEST_DEV_BROWSER_COMMAND || "dev-browser").trim(),
    packageDir: String(env.UI_TEST_DEV_BROWSER_PACKAGE_DIR || "").trim(),
    expectedVersion: EXPECTED_DEV_BROWSER_VERSION,
    baseUrl,
    appBasePath,
    email: String(env.UI_TEST_LOGIN_EMAIL || ""),
    password: String(env.UI_TEST_LOGIN_PASSWORD || ""),
    browserName,
    headless:
      args.headless === undefined
        ? parseBoolean(env.UI_TEST_HEADLESS, false)
        : args.headless,
    timeoutSeconds: parsePositiveInteger(
      args.timeout || env.UI_TEST_TIMEOUT_SECONDS,
      240,
      "UI_TEST_TIMEOUT_SECONDS",
    ),
    slowMs: parsePositiveInteger(
      args.slow || env.UI_TEST_STEP_DELAY_MS,
      0,
      "UI_TEST_STEP_DELAY_MS",
      0,
    ),
    idleTimeout,
    ignoreHttpsErrors:
      args.ignoreHttpsErrors === undefined
        ? parseBoolean(env.UI_TEST_IGNORE_HTTPS_ERRORS, false)
        : args.ignoreHttpsErrors,
    connectUrl: validateConnectValue(String(args.connect || env.UI_TEST_CONNECT_URL || "").trim()),
    reportRoot,
    dateRanges: dateRanges === undefined ? loadDateRanges() : dateRanges,
  };
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function listMarkdownFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listMarkdownFiles(fullPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      files.push(fullPath);
    }
  }
  return files.sort((left, right) => left.localeCompare(right, "zh-Hans-CN"));
}

export function resolveCases(targetArg = "") {
  const target = targetArg
    ? path.resolve(PROJECT_ROOT, targetArg)
    : CASES_ROOT;

  if (!fs.existsSync(target)) throw new Error(`用例目标不存在：${target}`);
  const realCasesRoot = fs.realpathSync(CASES_ROOT);
  const realTarget = fs.realpathSync(target);
  if (!isInside(realCasesRoot, realTarget)) {
    throw new Error(`只允许执行 ui_test/cases 内的 Markdown：${target}`);
  }

  const stat = fs.statSync(realTarget);
  if (stat.isDirectory()) return listMarkdownFiles(realTarget);
  if (!stat.isFile() || !realTarget.toLowerCase().endsWith(".md")) {
    throw new Error(`用例目标必须是 Markdown 文件或目录：${target}`);
  }
  return [realTarget];
}

function extractSection(markdown, heading) {
  const headings = [...markdown.matchAll(/^##\s+(.+?)\s*$/gm)];
  const index = headings.findIndex((match) => match[1]?.trim() === heading);
  if (index < 0) return "";
  const current = headings[index];
  const next = headings[index + 1];
  const start = current.index + current[0].length;
  const end = next ? next.index : markdown.length;
  return markdown.slice(start, end).trim();
}

export function parseMarkdownCase(markdown, caseFile = "case.md") {
  const sections = Object.fromEntries(
    REQUIRED_SECTIONS.map((heading) => [heading, extractSection(markdown, heading)]),
  );
  const codeSection = sections["测试代码"];
  const codeMatch = /```(?:javascript|js)\s*\r?\n([\s\S]*?)\r?\n```/i.exec(codeSection);
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() || path.basename(caseFile, ".md");
  return {
    title,
    caseFile,
    sections,
    code: codeMatch?.[1]?.trim() || "",
    hasCodeFence: Boolean(codeMatch),
  };
}

export function validateCaseSource(parsedCase) {
  const issues = [];
  for (const heading of REQUIRED_SECTIONS) {
    if (!parsedCase.sections[heading]) issues.push(`缺少或为空：## ${heading}`);
  }
  if (parsedCase.sections["测试代码"] && !parsedCase.hasCodeFence) {
    issues.push("## 测试代码必须包含 javascript 代码块");
  }

  const code = parsedCase.code;
  if (!code || PLACEHOLDER_PATTERN.test(code)) {
    issues.push("测试代码为空或仍为占位内容");
    return issues;
  }

  const forbidden = [
    [/^\s*import(?:\s|\()/m, "QuickJS 中禁止 import"],
    [/\brequire\s*\(/, "QuickJS 中禁止 require"],
    [/\bprocess\b/, "QuickJS 中禁止 process；请读取 TEST_CONTEXT"],
    [/\bfetch\s*\(/, "QuickJS 中禁止 fetch；UI 用例应通过页面操作"],
    [/\bWebSocket\b/, "QuickJS 中禁止 WebSocket"],
    [/(?:__dirname|__filename)/, "QuickJS 中禁止 Node.js 路径全局变量"],
    [/\.goto\(\s*["'`]https?:\/\//i, "page.goto 禁止硬编码绝对站点地址"],
    [/\b(?:password|passwd|token|apiKey)\s*=\s*["'`][^"'`]+/i, "疑似硬编码凭据"],
  ];
  for (const [pattern, message] of forbidden) {
    if (pattern.test(code)) issues.push(message);
  }

  if (!/\bUI_TEST\.getPage\s*\(/.test(code)) {
    issues.push("必须使用 UI_TEST.getPage() 获取由 runner 管理的页面");
  }
  if (/\bbrowser\.getPage\s*\(/.test(code)) {
    issues.push("不要直接调用 browser.getPage()；请使用 UI_TEST.getPage() 保证截图和回收");
  }
  if (!/\bTEST_CONTEXT\.baseUrl\b/.test(code)) {
    issues.push("必须从 TEST_CONTEXT.baseUrl 构造目标地址");
  }
  if (!/(?:throw\s+new\s+Error|waitForURL\s*\(|waitForFunction\s*\(|\.waitFor\s*\()/m.test(code)) {
    issues.push("未发现可判定结果的业务断言或状态等待");
  }
  return issues;
}

function safeName(value, fallback = "case") {
  const normalized = String(value || "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized.slice(0, 80) || fallback;
}

function relativeCasePath(caseFile) {
  return path.relative(PROJECT_ROOT, caseFile).split(path.sep).join("/");
}

export function buildSandboxScript(parsedCase, config, execution = {}) {
  const relativePath = relativeCasePath(parsedCase.caseFile);
  const pageName = execution.pageName || safeName(`case-${relativePath.replace(/\.md$/i, "")}`);
  const closePage = execution.closePage !== false;
  const context = {
    baseUrl: config.baseUrl,
    appBasePath: config.appBasePath,
    email: config.email,
    password: config.password,
    ...caseDateRange(parsedCase, config.dateRanges),
  };
  const contextLiteral = JSON.stringify(context).replace(/[\u2028\u2029]/g, (character) =>
    character === "\u2028" ? "\\u2028" : "\\u2029",
  );
  const slowMs = Number.isFinite(Number(config.slowMs))
    ? Math.max(0, Math.trunc(Number(config.slowMs)))
    : 0;
  const caseCode = (slowMs > 0
    ? parsedCase.code
        .replace(/await\s+UI_TEST\.step\(/g, "UI_TEST.step(")
        .replace(/UI_TEST\.step\(/g, "await UI_TEST.step(")
    : parsedCase.code)
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

  return `
const TEST_CONTEXT = Object.freeze(${contextLiteral});
const __UI_TEST_PAGE_NAME = ${JSON.stringify(pageName)};
const __UI_TEST_CLOSE_PAGE = ${closePage};
const __UI_TEST_SLOW_MS = ${slowMs};
let __uiTestPage = null;

const __uiTestSafeName = (value) => {
  const text = String(value || "evidence").replace(/[^A-Za-z0-9._-]+/g, "-");
  return text.replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "evidence";
};

const UI_TEST = Object.freeze({
  recordCheck(result) {
    console.log("[UI_TEST_CHECK] " + JSON.stringify(result));
  },
  async getPage() {
    if (!__uiTestPage) {
      __uiTestPage = await browser.getPage(__UI_TEST_PAGE_NAME);
    }
    return __uiTestPage;
  },
  async step(message) {
    console.log("[UI_TEST_STEP] " + String(message || ""));
    if (__UI_TEST_SLOW_MS > 0) {
      await new Promise((resolve) => setTimeout(resolve, __UI_TEST_SLOW_MS));
    }
  },
  requireConfig(keys) {
    const missing = (Array.isArray(keys) ? keys : []).filter((key) => !String(TEST_CONTEXT[key] || "").trim());
    if (missing.length > 0) {
      throw new Error("[UI_TEST_BLOCKED] 缺少运行配置：" + missing.join(", "));
    }
  },
  async screenshot(label = "evidence") {
    const page = await this.getPage();
    const fileName = __UI_TEST_PAGE_NAME + "-" + __uiTestSafeName(label) + "-" + Date.now() + ".png";
    const savedPath = await saveScreenshot(await page.screenshot({ fullPage: true }), fileName);
    console.log("[UI_TEST_SCREENSHOT] " + JSON.stringify({ path: savedPath, label: String(label) }));
    return savedPath;
  },
});

try {
  await (async () => {
${caseCode}
  })();
  if (__uiTestPage) {
    try {
      console.log("[UI_TEST_STEP] 保存成功截图");
      await UI_TEST.screenshot("passed");
    } catch (screenshotError) {
      console.error("[UI_TEST_SCREENSHOT_ERROR] " + String(screenshotError));
    }
  }
  console.log("[UI_TEST_RESULT] passed");
} catch (error) {
  const detail = error && error.stack ? error.stack : String(error);
  console.error("[UI_TEST_ERROR] " + detail);
  if (__uiTestPage) {
    try {
      console.log("[UI_TEST_STEP] 保存失败截图");
      await UI_TEST.screenshot("failure");
    } catch (screenshotError) {
      console.error("[UI_TEST_SCREENSHOT_ERROR] " + String(screenshotError));
    }
  }
  throw error;
} finally {
  if (__uiTestPage && __UI_TEST_CLOSE_PAGE) {
    try {
      await browser.closePage(__UI_TEST_PAGE_NAME);
    } catch (closeError) {
      console.error("[UI_TEST_CLOSE_ERROR] " + String(closeError));
    }
  }
}
`.trimStart();
}

function appendLimited(current, chunk) {
  if (current.length >= MAX_OUTPUT_BYTES) return current;
  const remaining = MAX_OUTPUT_BYTES - current.length;
  return current + String(chunk).slice(0, remaining);
}

export function spawnWithInput(command, args, input, timeoutMs, onLine) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    if (onLine) {
      for (const stream of [child.stdout, child.stderr]) {
        createInterface({ input: stream, crlfDelay: Infinity }).on("line", onLine);
      }
    }
    child.stdout.on("data", (chunk) => {
      stdout = appendLimited(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = appendLimited(stderr, chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: appendLimited(stderr, error.message), timedOut });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

function buildDevBrowserArgs(config) {
  const args = [
    "--browser",
    config.browserName,
    "--timeout",
    String(config.timeoutSeconds),
    "--idle-timeout",
    config.idleTimeout,
  ];
  if (config.headless) args.push("--headless");
  if (config.ignoreHttpsErrors) args.push("--ignore-https-errors");
  if (config.connectUrl === "auto") args.push("--connect");
  else if (config.connectUrl) args.push(`--connect=${config.connectUrl}`);
  return args;
}

function commandLocations(command) {
  if (path.isAbsolute(command) || command.includes(path.sep) || command.includes("/")) {
    return [path.resolve(command)];
  }
  const lookup = process.platform === "win32"
    ? spawnSync("where.exe", [command], { encoding: "utf8", windowsHide: true })
    : spawnSync("which", [command], { encoding: "utf8" });
  if (lookup.status !== 0) return [];
  return String(lookup.stdout || "")
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function findPackageDirectory(command, explicitPackageDir = "") {
  const candidates = [];
  if (explicitPackageDir) candidates.push(path.resolve(explicitPackageDir));

  for (const location of commandLocations(command)) {
    let current = path.dirname(fs.realpathSync(location));
    for (let depth = 0; depth < 6; depth += 1) {
      candidates.push(current);
      candidates.push(path.join(current, "node_modules", "dev-browser"));
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  if (process.platform === "win32" && process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, "npm", "node_modules", "dev-browser"));
  }

  for (const candidate of candidates) {
    const packageFile = path.join(candidate, "package.json");
    if (!fs.existsSync(packageFile)) continue;
    try {
      const packageJson = JSON.parse(fs.readFileSync(packageFile, "utf8"));
      if (packageJson.name === "dev-browser") return { packageDir: candidate, packageJson };
    } catch {
      // Ignore unrelated or invalid package files and continue searching.
    }
  }
  return null;
}

function resolveRuntimeExecutable(command, packageDir) {
  if (process.platform === "win32") {
    const nativeBinary = path.join(packageDir, "bin", "dev-browser-windows-x64.exe");
    if (fs.existsSync(nativeBinary)) return nativeBinary;
    throw new Error(`dev-browser Windows 原生程序不存在：${nativeBinary}`);
  }

  const locations = commandLocations(command);
  if (locations.length > 0) return locations[0];
  const packageBin = path.join(packageDir, "bin", "dev-browser.js");
  if (fs.existsSync(packageBin)) return packageBin;
  throw new Error(`无法定位 dev-browser 可执行程序：${command}`);
}

export function checkDevBrowser(config) {
  const packageInfo = findPackageDirectory(config.command, config.packageDir);
  if (!packageInfo) {
    throw new Error(
      `无法定位 dev-browser npm 包。请确认已安装 dev-browser@${config.expectedVersion}，或设置 UI_TEST_DEV_BROWSER_PACKAGE_DIR。`,
    );
  }
  const version = String(packageInfo.packageJson.version || "");
  if (version !== config.expectedVersion) {
    throw new Error(
      `dev-browser 版本不匹配：期望 ${config.expectedVersion}，检测到 ${version || "unknown"}`,
    );
  }

  const executable = resolveRuntimeExecutable(config.command, packageInfo.packageDir);
  const run = spawnSync(executable, ["--help"], {
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: 10000,
  });
  if (run.error || run.status !== 0) {
    const detail = run.error?.message || run.stderr || run.stdout || "command unavailable";
    throw new Error(`无法执行 ${executable} --help：${String(detail).trim()}`);
  }
  return { version, executable, packageDir: packageInfo.packageDir };
}

export function redactText(text, config) {
  let redacted = String(text || "");
  const secrets = [config.password, config.email].filter((value) => String(value || "").length >= 3);
  for (const secret of secrets) {
    redacted = redacted.split(String(secret)).join("[REDACTED]");
  }
  return redacted;
}

function parseScreenshotMarkers(output) {
  const screenshots = [];
  for (const line of String(output || "").split(/\r?\n/)) {
    const marker = "[UI_TEST_SCREENSHOT] ";
    const index = line.indexOf(marker);
    if (index < 0) continue;
    try {
      const item = JSON.parse(line.slice(index + marker.length));
      if (item && typeof item.path === "string") screenshots.push(item);
    } catch {
      // Invalid evidence markers stay in the log but are not trusted as paths.
    }
  }
  return screenshots;
}

function copyScreenshots(markers, screenshotDir, caseLabel) {
  const copied = [];
  fs.mkdirSync(screenshotDir, { recursive: true });
  const allowedRoot = path.resolve(os.homedir(), ".dev-browser", "tmp");
  for (let index = 0; index < markers.length; index += 1) {
    const requestedSource = path.resolve(markers[index].path);
    if (!fs.existsSync(requestedSource) || !fs.statSync(requestedSource).isFile()) continue;
    const source = fs.realpathSync(requestedSource);
    if (!isInside(allowedRoot, source)) continue;
    const extension = path.extname(source).toLowerCase() === ".png" ? ".png" : ".bin";
    const destination = path.join(screenshotDir, `${caseLabel}-${index + 1}${extension}`);
    fs.copyFileSync(source, destination);
    copied.push(destination);
  }
  return copied;
}

function timestamp() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildHtmlReport(summary) {
  const rows = summary.results
    .map(
      (result) => `
        <tr class="${escapeHtml(result.status)}">
          <td>${escapeHtml(result.caseName)}</td>
          <td>${result.dateRange ? escapeHtml(`${result.dateRange.startDate} 至 ${result.dateRange.endDate}（${result.dateRange.source}）`) : "—"}</td>
          <td>${escapeHtml(result.status)}</td>
          <td>${escapeHtml(result.message)}${(result.checks || []).map((check) => `<div class="check-${escapeHtml(check.status)}"><strong>${check.status === "warning" ? "⚠ 告警" : "检查通过"}：${escapeHtml(check.name)}</strong><br>${escapeHtml(check.message)}<br>${check.dateRange ? escapeHtml(`${check.dateRange.startDate} 至 ${check.dateRange.endDate}`) : ""}</div>`).join("")}</td>
          <td>${Math.round(result.durationMs / 100) / 10}s</td>
          <td>${result.screenshots
            .map((item) => `<a href="${escapeHtml(item)}">截图</a>`)
            .join(" ")}</td>
          <td>${result.logFile ? `<a href="${escapeHtml(result.logFile)}">日志</a>` : ""}</td>
        </tr>`,
    )
    .join("");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>UI Test Report</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 32px; color: #1f2937; }
    .summary { display: flex; gap: 16px; margin: 20px 0; }
    .card { padding: 12px 18px; border: 1px solid #d1d5db; border-radius: 8px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #d1d5db; padding: 10px; text-align: left; vertical-align: top; }
    th { background: #f3f4f6; }
    tr.passed td:nth-child(3) { color: #047857; font-weight: 700; }
    tr.failed td:nth-child(3) { color: #b91c1c; font-weight: 700; }
    tr.blocked td:nth-child(3) { color: #b45309; font-weight: 700; }
    .check-warning { background: #fff1f2; border: 1px solid #e11d48; color: #9f1239; padding: 8px; margin-top: 8px; }
    .check-passed { color: #047857; margin-top: 8px; }
  </style>
</head>
<body>
  <h1>UI Test Report</h1>
  <p>开始时间：${escapeHtml(summary.startedAt)}</p>
  <p>目标环境：${escapeHtml(summary.target.baseUrl)}${escapeHtml(summary.target.appBasePath)}</p>
  <div class="summary">
    <div class="card">总计：${summary.total}</div>
    <div class="card">通过：${summary.passed}</div>
    <div class="card">失败：${summary.failed}</div>
    <div class="card">阻塞：${summary.blocked}</div>
    <div class="card">检查告警：${summary.warningChecks ?? summary.results.reduce((count, result) => count + (result.checks || []).filter((check) => check.status === "warning").length, 0)}</div>
  </div>
  <table>
    <thead><tr><th>用例</th><th>时间范围与来源</th><th>状态</th><th>说明</th><th>耗时</th><th>截图</th><th>日志</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>\n`;
}

function writeReports(reportDir, startedAt, config, results) {
  const counts = {
    passed: results.filter((item) => item.status === "passed").length,
    failed: results.filter((item) => item.status === "failed").length,
    blocked: results.filter((item) => item.status === "blocked").length,
    warningChecks: results.reduce((count, item) => count + (item.checks || []).filter((check) => check.status === "warning").length, 0),
  };
  const summary = {
    version: 1,
    startedAt,
    finishedAt: new Date().toISOString(),
    devBrowserVersion: config.expectedVersion,
    target: {
      baseUrl: config.baseUrl,
      appBasePath: config.appBasePath,
      browserName: config.browserName,
      headless: config.headless,
      sharedSession: Boolean(config.sharedSession),
    },
    total: results.length,
    ...counts,
    results,
  };
  const summaryFile = path.join(reportDir, "summary.json");
  const htmlFile = path.join(reportDir, "report.html");
  fs.writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  fs.writeFileSync(htmlFile, buildHtmlReport(summary), "utf8");
  return { summary, summaryFile, htmlFile };
}

function blockedResult(parsedCase, message, dateRange = null) {
  return {
    caseName: parsedCase.title,
    caseFile: relativeCasePath(parsedCase.caseFile),
    dateRange,
    status: "blocked",
    message,
    durationMs: 0,
    screenshots: [],
    logFile: "",
  };
}

async function executeCase(parsedCase, config, reportDir, execution = {}) {
  const started = Date.now();
  // 日志与截图文件名保留中文，仅替换文件系统不支持的字符；
  // 避免非 ASCII 用例名称被过滤后产生文件名冲突。
  const caseLabel =
    path.basename(parsedCase.caseFile, ".md").replace(/[\\/:*?"<>|]+/g, "-").trim() || "case";
  const script = buildSandboxScript(parsedCase, config, execution);
  const logDir = path.join(reportDir, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, `${caseLabel}.log`);
  fs.writeFileSync(logPath, "", "utf8");
  console.log(`[RUNNER] 日志 ${logPath}`);
  const run = await spawnWithInput(
    config.runtimeCommand || config.command,
    buildDevBrowserArgs(config),
    script,
    (config.timeoutSeconds + 20) * 1000,
    (line) => {
      // 按完整行脱敏，避免账号、密码被拆到多个输出块后泄露。
      const safeLine = redactText(line, config);
      fs.appendFileSync(logPath, `${safeLine}\n`, "utf8");
      if (/\[UI_TEST_(?:STEP|ERROR|RESULT|SCREENSHOT_ERROR)\]/.test(safeLine)) {
        console.log(safeLine);
      }
    },
  );
  const rawOutput = `${run.stdout || ""}${run.stderr ? `\n${run.stderr}` : ""}`;
  const output = redactText(rawOutput, config);
  fs.writeFileSync(logPath, output, "utf8");
  const checks = parseCheckResults(output);

  let status = "failed";
  let message = "测试执行失败";
  if (run.timedOut) {
    message = `runner 等待超过 ${config.timeoutSeconds + 20} 秒`;
  } else if (rawOutput.includes("[UI_TEST_BLOCKED]")) {
    status = "blocked";
    message = /\[UI_TEST_BLOCKED\][^\r\n]*/.exec(output)?.[0] || "运行配置不满足用例前置条件";
  } else if (run.code === 0 && rawOutput.includes("[UI_TEST_RESULT] passed")) {
    status = "passed";
    message = checks.some((check) => check.status === "warning") ? "业务步骤通过，存在检查告警" : "测试通过";
  } else {
    const errorLine = output
      .split(/\r?\n/)
      .find((line) => line.includes("[UI_TEST_ERROR]"));
    message = errorLine?.replace(/^.*?\[UI_TEST_ERROR\]\s*/, "").trim() || `dev-browser 退出码：${run.code ?? "unknown"}`;
  }

  // 截图按执行结果分开存放：通过的进 passed/，失败或阻塞的进 failed/。
  const screenshotPaths = copyScreenshots(
    parseScreenshotMarkers(rawOutput),
    path.join(reportDir, "screenshots", status === "passed" ? "passed" : "failed"),
    caseLabel,
  ).map((item) => path.relative(reportDir, item).split(path.sep).join("/"));

  return {
    caseName: parsedCase.title,
    caseFile: relativeCasePath(parsedCase.caseFile),
    dateRange: caseDateRange(parsedCase, config.dateRanges),
    checks,
    status,
    message,
    durationMs: Date.now() - started,
    screenshots: screenshotPaths,
    logFile: path.relative(reportDir, logPath).split(path.sep).join("/"),
  };
}

async function closeSharedPage(config, pageName) {
  const script = `
try {
  await browser.closePage(${JSON.stringify(pageName)});
  console.log("[UI_TEST_SESSION] shared page closed");
} catch (error) {
  console.warn("[UI_TEST_SESSION] shared page cleanup skipped: " + String(error));
}
`.trimStart();
  await spawnWithInput(
    config.runtimeCommand || config.command,
    buildDevBrowserArgs(config),
    script,
    Math.min((config.timeoutSeconds + 20) * 1000, 30000),
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.checkSetup) {
    const config = loadConfig(args, { requireTarget: false });
    const runtime = checkDevBrowser(config);
    console.log(`[SETUP] dev-browser ${runtime.version} 可用`);
    console.log(`[SETUP] executable ${runtime.executable}`);
    return;
  }

  const cases = resolveCases(args.target);
  if (cases.length === 0) {
    if (args.validateOnly) {
      console.log("[VALIDATION] ui_test/cases 中还没有 Markdown 用例");
      return;
    }
    throw new Error("没有匹配到可执行用例");
  }

  const parsedCases = cases.map((caseFile) =>
    parseMarkdownCase(fs.readFileSync(caseFile, "utf8"), caseFile),
  );
  const validation = parsedCases.map((parsedCase) => ({
    parsedCase,
    issues: validateCaseSource(parsedCase),
  }));
  const dateRanges = loadDateRanges();
  for (const item of validation) {
    try {
      item.dateRange = caseDateRange(item.parsedCase, dateRanges);
    } catch (error) {
      item.issues.push(error.message);
    }
  }

  if (args.validateOnly) {
    let invalid = 0;
    for (const item of validation) {
      if (item.issues.length === 0) {
        const rangeLabel = item.dateRange
          ? ` | ${item.dateRange.startDate} 至 ${item.dateRange.endDate}（${item.dateRange.source}）`
          : "";
        console.log(`[VALIDATION] PASS ${relativeCasePath(item.parsedCase.caseFile)}${rangeLabel}`);
      } else {
        invalid += 1;
        console.error(
          `[VALIDATION] BLOCKED ${relativeCasePath(item.parsedCase.caseFile)}\n  - ${item.issues.join("\n  - ")}`,
        );
      }
    }
    if (invalid > 0) process.exitCode = 1;
    return;
  }

  const config = loadConfig(args, { dateRanges });
  const targetLabel = safeName(args.target || "all-cases", "all-cases");
  const reportDir = path.join(config.reportRoot, `${timestamp()}_${targetLabel}`);
  fs.mkdirSync(reportDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const results = [];
  let runtimeError = "";
  const sharedSession = validation.length > 1;
  config.sharedSession = sharedSession;
  const sharedPageName = sharedSession
    ? safeName(`suite-${targetLabel}-${Date.now()}`)
    : "";

  try {
    const runtime = checkDevBrowser(config);
    config.runtimeCommand = runtime.executable;
    console.log(`[RUNNER] dev-browser ${runtime.version}`);
  } catch (error) {
    runtimeError = error instanceof Error ? error.message : String(error);
  }

  if (sharedSession && !runtimeError) {
    console.log(`[RUNNER] 会话模式 shared-page（${validation.length} 条用例复用同一页面）`);
  }

  try {
    for (const [index, item] of validation.entries()) {
      const label = `[${index + 1}/${validation.length}] ${item.parsedCase.title}`;
      if (item.issues.length > 0) {
        console.log(`[RUNNER] ${label} -> blocked`);
        results.push(blockedResult(item.parsedCase, item.issues.join("；"), item.dateRange));
        continue;
      }
      if (runtimeError) {
        console.log(`[RUNNER] ${label} -> blocked`);
        results.push(blockedResult(item.parsedCase, runtimeError, item.dateRange));
        continue;
      }

      console.log(`[RUNNER] ${label} -> running`);
      if (item.dateRange) {
        console.log(`[RUNNER] 时间范围 ${item.dateRange.startDate} 至 ${item.dateRange.endDate}（${item.dateRange.source}）`);
      }
      const result = await executeCase(item.parsedCase, config, reportDir, {
        pageName: sharedPageName,
        closePage: !sharedSession,
      });
      results.push(result);
      console.log(`[RUNNER] ${label} -> ${result.status}`);
    }
  } finally {
    if (sharedSession && !runtimeError) {
      await closeSharedPage(config, sharedPageName);
    }
  }

  const { summary, summaryFile, htmlFile } = writeReports(reportDir, startedAt, config, results);
  console.log(`[RUNNER] 统计 total=${summary.total} passed=${summary.passed} failed=${summary.failed} blocked=${summary.blocked} warningChecks=${summary.warningChecks}`);
  console.log(`[RUNNER] 报告目录 ${reportDir}`);
  console.log(`[RUNNER] Summary ${summaryFile}`);
  console.log(`[RUNNER] HTML ${htmlFile}`);
  if (summary.failed > 0 || summary.blocked > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_FILE) {
  main().catch((error) => {
    console.error(`[RUNNER] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
