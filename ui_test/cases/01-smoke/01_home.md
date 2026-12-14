# 首页加载

## 人工描述

打开已配置的测试站点，验证首页成功加载并包含可见内容。

## 用户操作

1. 访问测试站点首页。

## 用户期望

1. 页面主文档返回成功状态。
2. 页面具有非空标题和可见正文。

## 测试代码

```javascript
UI_TEST.requireConfig(["baseUrl"]);
const page = await UI_TEST.getPage();
UI_TEST.step("打开测试站点首页");
const response = await page.goto(
  TEST_CONTEXT.baseUrl + (TEST_CONTEXT.appBasePath || "/"),
  { waitUntil: "domcontentloaded" },
);
if (!response || !response.ok()) throw new Error("首页主文档未成功加载");
await page.locator("body").waitFor({ state: "visible" });
if (!(await page.title()).trim()) throw new Error("页面标题为空");
if (!(await page.locator("body").innerText()).trim()) throw new Error("页面正文为空");
```
