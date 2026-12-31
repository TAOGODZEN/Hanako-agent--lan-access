// Hana 局域网新版完整界面同源桥接脚本（在 1.6.60-beta 及后续新版 index.html 最顶部注入）
// 作用：
// 1. 让新版 Electron 前端无缝运行在手机/平板/电脑局域网浏览器中；
// 2. 自动拦截指向 http(s)://127.0.0.1:<port> 与 ws(s)://127.0.0.1:<port> 的全部请求（fetch / WebSocket / EventSource / XHR / img / iframe / media），
//    透明重写至当前同源局域网网关，并依靠 HttpOnly Cookie 完成鉴权（绝不向浏览器泄露本机真实 Bearer token）；
// 3. 在页面右侧提供轻巧的贴边模式切换入口（新版界面 <-> 经典界面 / 退出登录）；
// 4. 在手机/窄屏浏览器下自动优化侧边栏抽屉行为（首屏自动收起桌面侧边栏，点击主内容区自动关闭抽屉）。
(function () {
  if (window.__HANA_LAN_LIVE_BRIDGE__) return;
  window.__HANA_LAN_LIVE_BRIDGE__ = true;

  // 0. 非 HTTPS 局域网环境（http://192.168.x.x 等，isSecureContext === false）Web API 兼容补丁：
  // 浏览器仅在 HTTPS 或 127.0.0.1 下暴露 crypto.randomUUID 与 navigator.clipboard，
  // 而新版 Hanako 的内置「日报」、设置弹窗、预览面板、黑板卡片、频道切换等 20+ 处代码直接调用 crypto.randomUUID()，
  // 缺失会立即抛出 TypeError 触发 React ErrorBoundary 显示“此区域暂时无法显示”。
  (function ensureLanInsecureContextPolyfills() {
    function generateUuidV4() {
      var bytes = new Uint8Array(16);
      if (typeof crypto === "object" && crypto && typeof crypto.getRandomValues === "function") {
        crypto.getRandomValues(bytes);
      } else {
        for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = [];
      for (var j = 0; j < 16; j++) hex.push((bytes[j] + 0x100).toString(16).slice(1));
      return (
        hex[0] + hex[1] + hex[2] + hex[3] + "-" +
        hex[4] + hex[5] + "-" +
        hex[6] + hex[7] + "-" +
        hex[8] + hex[9] + "-" +
        hex[10] + hex[11] + hex[12] + hex[13] + hex[14] + hex[15]
      );
    }
    try {
      if (typeof Crypto !== "undefined" && Crypto.prototype && typeof Crypto.prototype.randomUUID !== "function") {
        Object.defineProperty(Crypto.prototype, "randomUUID", {
          value: generateUuidV4,
          configurable: true,
          writable: true,
        });
      }
    } catch { /* ignore */ }
    try {
      if (typeof window.crypto === "object" && window.crypto && typeof window.crypto.randomUUID !== "function") {
        try {
          Object.defineProperty(window.crypto, "randomUUID", {
            value: generateUuidV4,
            configurable: true,
            writable: true,
          });
        } catch {
          window.crypto.randomUUID = generateUuidV4;
        }
      }
    } catch { /* ignore */ }
    // 非 HTTPS 局域网下补充 navigator.clipboard.writeText 兜底，保证手机端复制按钮可用
    try {
      if (typeof navigator === "object" && navigator && (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function")) {
        var fallbackClipboard = {
          writeText: function (text) {
            return new Promise(function (resolve, reject) {
              try {
                var ta = document.createElement("textarea");
                ta.value = String(text == null ? "" : text);
                ta.setAttribute("readonly", "");
                ta.style.position = "fixed";
                ta.style.top = "-9999px";
                ta.style.left = "-9999px";
                ta.style.opacity = "0";
                (document.body || document.documentElement).appendChild(ta);
                ta.focus();
                ta.select();
                var ok = document.execCommand("copy");
                ta.remove();
                if (ok) resolve();
                else reject(new Error("clipboard-copy-failed"));
              } catch (err) {
                reject(err);
              }
            });
          },
        };
        try {
          Object.defineProperty(navigator, "clipboard", {
            value: fallbackClipboard,
            configurable: true,
          });
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  })();

  var PLACEHOLDER_TOKEN = "lan-cookie-session";
  var currentPort = window.location.port || (window.location.protocol === "https:" ? "443" : "80");
  var currentOrigin = window.location.origin;
  var wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  var currentWsOrigin = wsProtocol + "//" + window.location.host;

  // 供新版 modules/platform.js 读取
  window.__HANA_DEV_WEB__ = {
    apiBaseUrl: currentOrigin,
    serverPort: currentPort,
  };
  try {
    localStorage.setItem("hana-token", PLACEHOLDER_TOKEN);
  } catch { /* ignore */ }

  // 捕获 modules/platform.js 生成的 Web 降级 platform 对象，并在其初始化完成后同步暴露给 window.hana。
  // 这样新版 1.6.60-beta 的设置弹窗 (useSettingsRuntime) 会走 getServerPort/getServerToken 路径，
  // 避免在局域网非 loopback origin 下因 same-origin trust check 失败而报“无法连接服务”。
  try {
    var _platformValue;
    Object.defineProperty(window, "platform", {
      configurable: true,
      enumerable: true,
      get: function () { return _platformValue; },
      set: function (val) {
        _platformValue = val;
        if (val && typeof val === "object" && !window.hana) {
          window.hana = val;
        }
      },
    });
  } catch { /* ignore */ }

  var LOCAL_HTTP_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/.*)?$/i;
  var LOCAL_WS_RE = /^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/.*)?$/i;

  function cleanPlaceholderQuery(pathAndQuery) {
    if (!pathAndQuery || pathAndQuery.indexOf(PLACEHOLDER_TOKEN) === -1) return pathAndQuery;
    try {
      var u = new URL(pathAndQuery, currentOrigin);
      if (u.searchParams.get("token") === PLACEHOLDER_TOKEN) {
        u.searchParams.delete("token");
      }
      return u.pathname + u.search + u.hash;
    } catch {
      return pathAndQuery;
    }
  }

  function rewriteHttpUrl(raw) {
    if (typeof raw !== "string") return raw;
    var m = LOCAL_HTTP_RE.exec(raw);
    if (!m) return raw;
    var rewritten = currentOrigin + cleanPlaceholderQuery(m[1] || "/");
    // 同时重写嵌套在查询参数中的 127.0.0.1 URL（如 hana-css / hana-asset-base / hana-palette-*）
    if (rewritten.indexOf("127.0.0.1") !== -1 || rewritten.indexOf("localhost") !== -1) {
      try {
        var u = new URL(rewritten);
        var changed = false;
        u.searchParams.forEach(function (val, key) {
          if (LOCAL_HTTP_RE.test(val)) {
            u.searchParams.set(key, rewriteHttpUrl(val));
            changed = true;
          }
        });
        if (changed) return u.toString();
      } catch { /* ignore */ }
    }
    return rewritten;
  }

  function rewriteWsUrl(raw) {
    if (typeof raw !== "string") return raw;
    var m = LOCAL_WS_RE.exec(raw);
    if (!m) return raw;
    return currentWsOrigin + cleanPlaceholderQuery(m[1] || "/");
  }

  // 1. 拦截 window.fetch
  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var nextInput = input;
    var nextInit = init ? Object.assign({}, init) : {};
    if (typeof input === "string") {
      nextInput = rewriteHttpUrl(input);
    } else if (input instanceof URL) {
      nextInput = rewriteHttpUrl(input.href);
    } else if (input && typeof input === "object" && typeof input.url === "string") {
      var rewritten = rewriteHttpUrl(input.url);
      if (rewritten !== input.url) {
        nextInput = new Request(rewritten, input);
      }
    }

    // 剥离占位 token，并标记为新版 live 客户端，让浏览器使用同源 HttpOnly Cookie 与网关鉴权
    var hdrs = new Headers(nextInit.headers || (nextInput instanceof Request ? nextInput.headers : undefined));
    if (hdrs.get("authorization") === "Bearer " + PLACEHOLDER_TOKEN) {
      hdrs.delete("authorization");
    }
    hdrs.set("X-Hana-Lan-Client", "live");
    nextInit.headers = hdrs;
    if (!nextInit.credentials) {
      nextInit.credentials = "same-origin";
    }
    return origFetch(nextInput, nextInit);
  };

  // 2. 拦截 window.WebSocket
  var OrigWebSocket = window.WebSocket;
  function PatchedWebSocket(url, protocols) {
    var target = typeof url === "string"
      ? rewriteWsUrl(url)
      : (url instanceof URL ? rewriteWsUrl(url.href) : url);
    return protocols !== undefined
      ? new OrigWebSocket(target, protocols)
      : new OrigWebSocket(target);
  }
  PatchedWebSocket.prototype = OrigWebSocket.prototype;
  PatchedWebSocket.CONNECTING = OrigWebSocket.CONNECTING;
  PatchedWebSocket.OPEN = OrigWebSocket.OPEN;
  PatchedWebSocket.CLOSING = OrigWebSocket.CLOSING;
  PatchedWebSocket.CLOSED = OrigWebSocket.CLOSED;
  window.WebSocket = PatchedWebSocket;

  // 3. 拦截 EventSource（SSE）
  if (typeof window.EventSource === "function") {
    var OrigEventSource = window.EventSource;
    function PatchedEventSource(url, config) {
      var target = typeof url === "string" ? rewriteHttpUrl(url) : url;
      var nextCfg = Object.assign({ withCredentials: true }, config || {});
      return new OrigEventSource(target, nextCfg);
    }
    PatchedEventSource.prototype = OrigEventSource.prototype;
    PatchedEventSource.CONNECTING = OrigEventSource.CONNECTING;
    PatchedEventSource.OPEN = OrigEventSource.OPEN;
    PatchedEventSource.CLOSED = OrigEventSource.CLOSED;
    window.EventSource = PatchedEventSource;
  }

  // 4. 拦截 XMLHttpRequest
  var origXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    if (typeof url === "string") args[1] = rewriteHttpUrl(url);
    return origXhrOpen.apply(this, args);
  };

  // 5. 拦截 DOM 元素的 src / href（保证头像、图片预览、音视频、v2 App 卡片 iframe 全部走同源网关）
  function patchProp(proto, prop) {
    if (!proto) return;
    var desc = Object.getOwnPropertyDescriptor(proto, prop);
    if (!desc || !desc.set) return;
    Object.defineProperty(proto, prop, {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set: function (val) {
        return desc.set.call(this, typeof val === "string" ? rewriteHttpUrl(val) : val);
      },
    });
  }
  patchProp(HTMLImageElement.prototype, "src");
  patchProp(HTMLIFrameElement.prototype, "src");
  patchProp(HTMLMediaElement.prototype, "src");
  patchProp(HTMLSourceElement.prototype, "src");
  patchProp(HTMLLinkElement.prototype, "href");

  var origSetAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if ((name === "src" || name === "href") && typeof value === "string") {
      value = rewriteHttpUrl(value);
    }
    return origSetAttr.call(this, name, value);
  };

  // 6. 移动端窄屏交互适配：
  // - 标记 html[data-platform="web"]（确保 Web 顶部栏去掉 macOS 红绿灯留白与 Windows 窗控按钮）
  // - 首屏检测到窄屏（<= 860px）且左侧栏处于默认展开状态时，自动收起侧边栏避免遮挡主聊天界面
  // - 展开侧边栏后，点击主内容区域自动收起抽屉
  function ensureWebPlatformAttr() {
    var root = document.documentElement;
    if (root && !root.getAttribute("data-platform")) {
      root.setAttribute("data-platform", "web");
    }
  }
  ensureWebPlatformAttr();

  function setupMobileDrawerUX() {
    ensureWebPlatformAttr();
    var autoCollapsedOnce = false;
    function tryAutoCollapseSidebar() {
      if (autoCollapsedOnce || window.innerWidth > 860) return;
      var sb = document.querySelector(".sidebar:not(.collapsed)");
      var toggle = document.querySelector(".tb-toggle-left");
      if (sb && toggle) {
        autoCollapsedOnce = true;
        toggle.click();
      }
    }
    // 等待 React 首帧挂载后检查一次（最多尝试 15 次 / ~3 秒）
    var attempts = 0;
    var timer = setInterval(function () {
      attempts++;
      tryAutoCollapseSidebar();
      if (autoCollapsedOnce || attempts >= 15) clearInterval(timer);
    }, 200);

    // 点击主内容区时自动收起移动端抽屉侧边栏
    document.addEventListener("pointerdown", function (ev) {
      if (window.innerWidth > 860) return;
      var target = ev.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".sidebar, .jian-sidebar, .titlebar, #hana-lan-switcher, [role='dialog'], [role='menu'], [role='listbox'], .context-menu, [data-overlay]")) return;
      var openLeft = document.querySelector(".sidebar:not(.collapsed)");
      if (openLeft) {
        var btnL = document.querySelector(".tb-toggle-left");
        if (btnL) btnL.click();
      }
      var openRight = document.querySelector(".jian-sidebar:not(.collapsed)");
      if (openRight) {
        var btnR = document.querySelector(".tb-toggle-right");
        if (btnR) btnR.click();
      }
    }, true);
  }

  // 7. 移动端自带「日报」（Feed）触控手势与阅读返回适配：
  // 原因：Hanako 桌面版日报默认依赖鼠标滚轮/触控板 wheel（阈值 36px），
  // 拖拽手势仅支持竖向且要求拖动 > 30% 屏幕高度（~240px）或速度 > 800px/s，
  // 同时在移动浏览器下易被浏览器滚动接管或因轻微抖动误触发 < 4px 点击逻辑而直接进入第一张卡片阅读态。
  // 方案：捕获阶段接管触控（pointerType === "touch"）在日报浏览态下的卡片手势，
  // 支持上下滑与左右滑流畅切卡、防误触回弹、真正轻点才打开阅读，并在阅读态提供一键返回按钮。
  function setupMobileFeedTouchUX() {
    var SWIPE_DIST_PX = 42;
    var SWIPE_VEL_PX_S = 260;
    var TAP_MAX_DIST_PX = 10;
    var TAP_MAX_MS = 450;
    var IGNORE_SELECTOR = "[data-feed-actions], [data-feed-rail], [data-feed-task-bar], [data-feed-stamp-slot], [data-feed-new-pill], [data-feed-page-retry], [data-feed-end-card], button, a, input, textarea, [contenteditable='true']";

    var drag = null;
    var suppressClickUntil = 0;

    function dispatchWindowKey(key) {
      try {
        var ev = new KeyboardEvent("keydown", {
          key: key,
          code: key,
          bubbles: true,
          cancelable: true,
        });
        if (key === "Escape") {
          document.dispatchEvent(ev);
        } else {
          window.dispatchEvent(ev);
        }
      } catch { /* ignore */ }
    }

    function getCurrentFeedIndex(feedView) {
      var blocks = feedView.querySelectorAll("[data-feed-rail-block]");
      for (var i = 0; i < blocks.length; i++) {
        if (blocks[i].getAttribute("aria-current") === "true") return i;
      }
      return 0;
    }

    function resetCardVisual(cardEl, animate) {
      if (!cardEl) return;
      if (animate) {
        cardEl.style.transition = "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)";
        cardEl.style.transform = "";
        setTimeout(function () {
          if (!drag || drag.cardEl !== cardEl) {
            cardEl.style.transition = "";
          }
        }, 200);
      } else {
        cardEl.style.transition = "";
        cardEl.style.transform = "";
      }
    }

    function triggerCleanCardTap(stageEl, cardEl, clientX, clientY) {
      var origCapture = stageEl && stageEl.setPointerCapture;
      if (stageEl) {
        stageEl.setPointerCapture = function () {};
      }
      try {
        var common = {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          clientX: clientX,
          clientY: clientY,
        };
        cardEl.dispatchEvent(new PointerEvent("pointerdown", Object.assign({ buttons: 1 }, common)));
        cardEl.dispatchEvent(new PointerEvent("pointerup", Object.assign({ buttons: 0 }, common)));
      } catch { /* ignore */ } finally {
        if (stageEl) {
          if (origCapture) stageEl.setPointerCapture = origCapture;
          else delete stageEl.setPointerCapture;
        }
      }
    }

    document.addEventListener("pointerdown", function (ev) {
      if (ev.pointerType !== "touch") return;
      var target = ev.target;
      if (!(target instanceof Element)) return;
      var feedView = target.closest('[data-feed-view][data-phase="feed"]');
      if (!feedView) return;
      if (target.closest(IGNORE_SELECTOR)) return;
      var cardEl = target.closest("[data-feed-current-card]");
      var stageEl = target.closest("[data-feed-stage]");
      if (!cardEl || !stageEl) return;

      // 拦截桌面端 We/Xe 指针逻辑，避免滑动未达 240px 或浏览器取消时误触阅读第一张卡片
      ev.stopImmediatePropagation();
      drag = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        lastX: ev.clientX,
        lastY: ev.clientY,
        startedAt: Date.now(),
        maxDist: 0,
        moved: false,
        axis: null,
        cardEl: cardEl,
        stageEl: stageEl,
        feedView: feedView,
      };
      cardEl.style.transition = "none";
    }, true);

    document.addEventListener("pointermove", function (ev) {
      if (!drag || ev.pointerId !== drag.pointerId) return;
      ev.stopImmediatePropagation();
      var dx = ev.clientX - drag.startX;
      var dy = ev.clientY - drag.startY;
      drag.lastX = ev.clientX;
      drag.lastY = ev.clientY;
      var dist = Math.hypot(dx, dy);
      if (dist > drag.maxDist) drag.maxDist = dist;
      if (dist >= 8) {
        drag.moved = true;
        if (!drag.axis) {
          drag.axis = Math.abs(dy) >= Math.abs(dx) ? "y" : "x";
        }
      }
      if (drag.moved) {
        if (drag.axis === "y") {
          var oy = dy * 0.72;
          drag.cardEl.style.transform = "translate3d(0px, " + oy.toFixed(1) + "px, 0px) rotate(" + (oy * 0.018).toFixed(2) + "deg)";
        } else {
          var ox = dx * 0.72;
          drag.cardEl.style.transform = "translate3d(" + ox.toFixed(1) + "px, 0px, 0px) rotate(" + (ox * 0.025).toFixed(2) + "deg)";
        }
      }
    }, true);

    document.addEventListener("touchmove", function (ev) {
      if (!drag) return;
      if (ev.cancelable) ev.preventDefault();
    }, { capture: true, passive: false });

    function finishTouchDrag(ev, cancelled) {
      if (!drag || ev.pointerId !== drag.pointerId) return;
      ev.stopImmediatePropagation();
      var cur = drag;
      drag = null;

      if (cancelled) {
        resetCardVisual(cur.cardEl, true);
        return;
      }

      var dx = ev.clientX - cur.startX;
      var dy = ev.clientY - cur.startY;
      var dt = Math.max(1, Date.now() - cur.startedAt);

      // 1. 真正轻点（未滑动且位移 < 10px）：打开当前日报卡片阅读
      if (!cur.moved && cur.maxDist < TAP_MAX_DIST_PX && dt < TAP_MAX_MS) {
        resetCardVisual(cur.cardEl, false);
        triggerCleanCardTap(cur.stageEl, cur.cardEl, cur.startX, cur.startY);
        return;
      }

      // 2. 滑动手势：抑制后续幽灵点击，绝不误入阅读模式
      suppressClickUntil = Date.now() + 360;
      var absX = Math.abs(dx);
      var absY = Math.abs(dy);
      var velX = (absX / dt) * 1000;
      var velY = (absY / dt) * 1000;

      if (absY >= absX && (absY >= SWIPE_DIST_PX || velY >= SWIPE_VEL_PX_S)) {
        resetCardVisual(cur.cardEl, false);
        dispatchWindowKey(dy < 0 ? "ArrowDown" : "ArrowUp");
        return;
      }

      if (absX > absY && (absX >= SWIPE_DIST_PX || velX >= SWIPE_VEL_PX_S)) {
        if (dx < 0) {
          resetCardVisual(cur.cardEl, false);
          dispatchWindowKey("ArrowDown");
          return;
        }
        // 右滑返回上一张；第一张卡片时温和回弹，防止误关日报
        if (getCurrentFeedIndex(cur.feedView) > 0) {
          resetCardVisual(cur.cardEl, false);
          dispatchWindowKey("ArrowUp");
          return;
        }
      }

      // 未达切卡距离：回弹复位
      resetCardVisual(cur.cardEl, true);
    }

    document.addEventListener("pointerup", function (ev) {
      finishTouchDrag(ev, false);
    }, true);

    document.addEventListener("pointercancel", function (ev) {
      finishTouchDrag(ev, true);
    }, true);

    document.addEventListener("click", function (ev) {
      if (Date.now() > suppressClickUntil) return;
      var target = ev.target;
      if (target instanceof Element && target.closest("[data-feed-stage]")) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    }, true);

    // 移动端阅读态（data-presentation="discuss"）悬浮“返回卡片”按钮，解决手机无 Esc 键、难退出阅读的问题
    var backBtn = null;
    function syncFeedBackButton() {
      var discussView = document.querySelector('[data-feed-view][data-presentation="discuss"]');
      var shouldShow = !!discussView && (window.innerWidth <= 860 || (navigator.maxTouchPoints || 0) > 0);
      if (shouldShow) {
        if (!backBtn) {
          backBtn = document.createElement("button");
          backBtn.type = "button";
          backBtn.id = "hana-lan-feed-back";
          backBtn.className = "hana-lan-feed-back";
          backBtn.textContent = "← 返回日报";
          backBtn.addEventListener("click", function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            dispatchWindowKey("Escape");
          });
          document.body.appendChild(backBtn);
        }
        backBtn.hidden = false;
      } else if (backBtn) {
        backBtn.hidden = true;
      }
    }

    if (typeof MutationObserver === "function" && document.body) {
      var mo = new MutationObserver(syncFeedBackButton);
      mo.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-presentation", "data-phase"],
      });
    }
    window.addEventListener("resize", syncFeedBackButton);
    syncFeedBackButton();
  }

  // 实时同步移动端顶部系统状态栏 / Safari 顶栏 theme-color，使新版界面与任意 Hanako 主题浑然一体
  function setupMobileThemeChromeSync() {
    function parseRgbColor(raw) {
      if (!raw || typeof raw !== "string") return null;
      var s = raw.trim();
      var hex3 = s.match(/^#([0-9a-f]{3})$/i);
      if (hex3) {
        return [
          parseInt(hex3[1][0] + hex3[1][0], 16),
          parseInt(hex3[1][1] + hex3[1][1], 16),
          parseInt(hex3[1][2] + hex3[1][2], 16),
        ];
      }
      var hex6 = s.match(/^#([0-9a-f]{6})$/i);
      if (hex6) {
        var n = parseInt(hex6[1], 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      }
      var rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (rgb) {
        return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
      }
      return null;
    }

    function toHex(r, g, b) {
      return "#" + [r, g, b].map(function (v) {
        return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
      }).join("").toUpperCase();
    }

    function syncThemeChrome() {
      try {
        var rootStyle = window.getComputedStyle(document.documentElement);
        var bgVar = (rootStyle.getPropertyValue("--bg") || "").trim();
        var bodyBg = document.body ? (window.getComputedStyle(document.body).backgroundColor || "").trim() : "";
        var rgb = parseRgbColor(bgVar) || parseRgbColor(bodyBg);
        if (!rgb) return;
        var hex = toHex(rgb[0], rgb[1], rgb[2]);
        var lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
        var isDark = lum < 0.5;

        document.documentElement.style.backgroundColor = hex;
        document.documentElement.style.colorScheme = isDark ? "dark" : "light";

        var metaTheme = document.getElementById("hana-meta-theme-color") || document.querySelector('meta[name="theme-color"]');
        if (metaTheme && metaTheme.getAttribute("content") !== hex) {
          metaTheme.setAttribute("content", hex);
        }
        var metaBar = document.getElementById("hana-meta-status-bar") || document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
        var barStyle = isDark ? "black-translucent" : "default";
        if (metaBar && metaBar.getAttribute("content") !== barStyle) {
          metaBar.setAttribute("content", barStyle);
        }
      } catch { /* ignore */ }
    }

    syncThemeChrome();
    setTimeout(syncThemeChrome, 160);
    setTimeout(syncThemeChrome, 650);

    var themeSheet = document.getElementById("themeSheet");
    if (themeSheet) {
      themeSheet.addEventListener("load", syncThemeChrome);
    }

    if (typeof MutationObserver === "function") {
      var obs = new MutationObserver(function () {
        syncThemeChrome();
        setTimeout(syncThemeChrome, 120);
      });
      obs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "class", "style"],
      });
      if (themeSheet) {
        obs.observe(themeSheet, {
          attributes: true,
          attributeFilter: ["href"],
        });
      }
    }
  }

  function bootMobileUX() {
    setupMobileThemeChromeSync();
    setupMobileDrawerUX();
    setupMobileFeedTouchUX();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootMobileUX);
  } else {
    bootMobileUX();
  }
})();

