// Hana 远程与局域网双模式切换悬浮组件（/live/ 新版界面 <-> /lite/ 极简视图）
// 独立外部脚本，100% 满足 script-src 'self' 严格 CSP；支持触控/鼠标上下拖动停靠与偏好记忆。
(function () {
  if (window.__HANA_LAN_SWITCHER_MOUNTED__) return;
  window.__HANA_LAN_SWITCHER_MOUNTED__ = true;

  var MODE_COOKIE = "hana_lan_mode";
  var POS_KEY = "hana_lan_fab_top_v2";

  // 实时同步移动端浏览器动态可视高度与顶部偏移（兼容 iOS Safari / Android 软键盘弹出不飞顶）
  function syncVisualViewport() {
    var vv = window.visualViewport;
    if (!vv || window.innerWidth > 900) {
      document.documentElement.style.removeProperty("--lan-vvh");
      document.documentElement.style.removeProperty("--lan-vvt");
      return;
    }
    var h = Math.max(240, Math.round(vv.height));
    var t = Math.max(0, Math.round(vv.offsetTop || 0));
    document.documentElement.style.setProperty("--lan-vvh", h + "px");
    document.documentElement.style.setProperty("--lan-vvt", t + "px");
  }
  syncVisualViewport();
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncVisualViewport);
    window.visualViewport.addEventListener("scroll", syncVisualViewport);
  }
  window.addEventListener("resize", syncVisualViewport);
  window.addEventListener("orientationchange", function () {
    setTimeout(syncVisualViewport, 120);
  });

  function isLiveMode() {
    return window.location.pathname.indexOf("/live") === 0 || window.location.pathname.indexOf("/desktop") === 0;
  }

  function saveModePreference(mode) {
    try {
      document.cookie = MODE_COOKIE + "=" + encodeURIComponent(mode) + "; Path=/; SameSite=Lax; Max-Age=2592000";
    } catch { /* ignore */ }
  }

  function clampTop(px) {
    var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 640;
    var minTop = 58;
    var maxTop = Math.max(minTop, vh - 110);
    return Math.min(maxTop, Math.max(minTop, Math.round(px)));
  }

  function readSavedTop() {
    try {
      var raw = Number(localStorage.getItem(POS_KEY));
      if (Number.isFinite(raw) && raw > 0) return clampTop(raw);
    } catch { /* ignore */ }
    var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 640;
    return clampTop(vh * 0.46);
  }

  function saveTop(px) {
    try {
      localStorage.setItem(POS_KEY, String(Math.round(px)));
    } catch { /* ignore */ }
  }

  function mount() {
    if (!document.body || document.getElementById("hana-lan-switcher")) return;

    var live = isLiveMode();
    var targetMode = live ? "lite" : "live";
    var targetHref = live ? "/lite/" : "/live/";
    var targetLabel = live ? "切换至极简视图（低带宽）" : "切换至新版界面";
    var modeHint = live ? "当前：新版界面" : "当前：极简视图";
    var fabText = live ? "新版" : "极简";

    var wrap = document.createElement("div");
    wrap.id = "hana-lan-switcher";
    wrap.className = "hana-lan-switcher";
    wrap.setAttribute("data-mobile-gesture-ignore", "true");
    wrap.style.top = readSavedTop() + "px";

    wrap.innerHTML =
      '<button type="button" class="hana-lan-fab" id="hana-lan-fab" aria-haspopup="menu" aria-expanded="false" title="切换界面模式（可上下拖动）">' +
      '  <span class="hana-lan-fab-dot"></span><span>' + fabText + "</span>" +
      "</button>" +
      '<div class="hana-lan-menu" id="hana-lan-menu" role="menu" hidden>' +
      '  <div class="hana-lan-menu-head">' + modeHint + "</div>" +
      '  <button type="button" class="hana-lan-menu-item hana-lan-menu-primary" id="hana-lan-switch" role="menuitem">' + targetLabel + "</button>" +
      '  <button type="button" class="hana-lan-menu-item" id="hana-lan-reload" role="menuitem">刷新当前界面</button>' +
      '  <button type="button" class="hana-lan-menu-item hana-lan-menu-danger" id="hana-lan-logout" role="menuitem">退出登录</button>' +
      "</div>";

    document.body.appendChild(wrap);

    var fab = document.getElementById("hana-lan-fab");
    var menu = document.getElementById("hana-lan-menu");
    var btnSwitch = document.getElementById("hana-lan-switch");
    var btnReload = document.getElementById("hana-lan-reload");
    var btnLogout = document.getElementById("hana-lan-logout");

    function updateMenuDirection() {
      var rect = wrap.getBoundingClientRect();
      var openUp = rect.top > window.innerHeight * 0.55;
      menu.classList.toggle("open-up", openUp);
    }

    function setMenuOpen(open) {
      if (open) updateMenuDirection();
      menu.hidden = !open;
      fab.setAttribute("aria-expanded", String(open));
    }

    var dragging = false;
    var moved = false;
    var startY = 0;
    var startTop = 0;

    fab.addEventListener("pointerdown", function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      dragging = true;
      moved = false;
      startY = e.clientY;
      startTop = wrap.getBoundingClientRect().top;
      if (fab.setPointerCapture) {
        try { fab.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
    });

    fab.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      var dy = e.clientY - startY;
      if (!moved && Math.abs(dy) > 6) {
        moved = true;
        setMenuOpen(false);
      }
      if (moved) {
        var nextTop = clampTop(startTop + dy);
        wrap.style.top = nextTop + "px";
      }
    });

    function finishDrag(e) {
      if (!dragging) return;
      dragging = false;
      if (fab.releasePointerCapture && e && e.pointerId !== undefined) {
        try { fab.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      }
      if (moved) {
        saveTop(wrap.getBoundingClientRect().top);
      } else {
        setMenuOpen(menu.hidden);
      }
    }

    fab.addEventListener("pointerup", finishDrag);
    fab.addEventListener("pointercancel", function () { dragging = false; });

    document.addEventListener("click", function (e) {
      if (!menu.hidden && !wrap.contains(e.target)) {
        setMenuOpen(false);
      }
    });

    window.addEventListener("resize", function () {
      wrap.style.top = clampTop(wrap.getBoundingClientRect().top) + "px";
    });

    btnSwitch.addEventListener("click", function () {
      saveModePreference(targetMode);
      window.location.href = targetHref;
    });

    btnReload.addEventListener("click", function () {
      setMenuOpen(false);
      window.location.reload();
    });

    btnLogout.addEventListener("click", function () {
      setMenuOpen(false);
      fetch("/api/web-auth/logout", { method: "POST", credentials: "same-origin" })
        .finally(function () { window.location.reload(); });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
