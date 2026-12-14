# 正确账号登录成功

> 这是模板，不会被 runner 自动执行。复制到 `ui_test/cases/` 后，必须根据目标项目的真实页面和文案调整选择器与断言。

## 人工描述

使用配置中的正确测试账号登录系统，验证用户能够进入首页，并且页面展示登录后的用户身份。

## 用户操作

1. 打开登录页面。
2. 输入正确的测试账号和密码。
3. 点击登录按钮。

## 用户期望

1. 页面离开登录地址并进入登录后的首页。
2. 页面展示当前用户或退出登录入口。
3. 不出现登录失败或系统异常提示。

## 测试代码

```javascript
UI_TEST.requireConfig(["baseUrl", "email", "password"]);

const trimSlash = (value) => String(value || "").replace(/\/+$/, "");
const normalizePath = (value) => {
  const text = String(value || "/");
  return text.startsWith("/") ? text : `/${text}`;
};
const appUrl = (route) =>
  `${trimSlash(TEST_CONTEXT.baseUrl)}${normalizePath(TEST_CONTEXT.appBasePath).replace(/\/$/, "")}${normalizePath(route)}`;

const page = await UI_TEST.getPage();
UI_TEST.step("打开登录页面");
await page.goto(appUrl("/login"), { waitUntil: "domcontentloaded" });

const emailInput = page.getByLabel(/邮箱|账号|email/i).or(page.getByPlaceholder(/邮箱|账号|email/i)).first();
const passwordInput = page.getByLabel(/密码|password/i).or(page.getByPlaceholder(/密码|password/i)).first();
const loginButton = page.getByRole("button", { name: /登录|sign in/i }).first();

UI_TEST.step("填写账号密码并登录");
await emailInput.fill(TEST_CONTEXT.email);
await passwordInput.fill(TEST_CONTEXT.password);
await loginButton.click();

await page.waitForFunction(() => !window.location.pathname.endsWith("/login"), null, { timeout: 15000 });
if (page.url().endsWith("/login")) {
  throw new Error("登录后仍停留在登录页");
}

const visibleText = await page.locator("body").innerText();
if (/登录失败|系统异常|network error/i.test(visibleText)) {
  throw new Error("登录后页面仍显示失败或异常提示");
}

UI_TEST.step("登录成功并进入系统");
```
