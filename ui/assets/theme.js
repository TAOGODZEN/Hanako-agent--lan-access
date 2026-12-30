// 同步 Hana 宿主当前主题（暖纸 / 深色 / 樱花 / 用户自定义主题等）
// 遵循官方 v2 App 规范：首屏主动拉取 hana.theme.getSnapshot().cssUrl，
// 并订阅 hana.theme.subscribe() 实现用户切换主题时卡片实时换肤。

import { hana } from "./sdk.js";

const THEME_STYLE_ATTR = "data-hana-theme-style";

function markPlatform() {
  const ua = navigator.userAgent || "";
  const plat = /win/i.test(ua) ? "win32" : (/mac/i.test(ua) ? "darwin" : "web");
  document.documentElement.setAttribute("data-platform", plat);
}

async function injectThemeStylesheet(cssUrl) {
  if (!cssUrl) return;
  try {
    const response = await fetch(cssUrl, { credentials: "same-origin" });
    if (!response.ok) return;
    const css = await response.text();
    const head = document.head || document.documentElement;
    if (!head) return;
    let el = document.querySelector(`style[${THEME_STYLE_ATTR}]`);
    if (!el) {
      el = document.createElement("style");
      el.setAttribute(THEME_STYLE_ATTR, "");
      head.appendChild(el);
    }
    el.textContent = css;
  } catch (err) {
    console.warn("[hana-lan-access] theme sync failed:", err);
  }
}

export function followHostTheme() {
  markPlatform();
  try {
    const snap = hana?.theme?.getSnapshot?.();
    if (snap?.cssUrl) void injectThemeStylesheet(snap.cssUrl);
    hana?.theme?.subscribe?.((next) => {
      if (next?.cssUrl) void injectThemeStylesheet(next.cssUrl);
    });
  } catch (err) {
    console.warn("[hana-lan-access] theme subscribe unavailable:", err);
  }
}

