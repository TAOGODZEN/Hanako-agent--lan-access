// Hanako 超轻量「极简视图」（零框架，纯原生 ES，gzip 后 < 15KB，专治低带宽/远程专网卡顿）
// 包含全部一、二档能力：流式对话 + 停止生成 + 轻量 Markdown/代码复制 + 思考/工具折叠 + 历史会话/多助手/CWD +
// 群聊频道 + 模型与权限模式切换 + 本地压缩发图 + 操作审批弹窗 + 纯文字版自带日报。
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const els = {
    btnDrawer: $("btn-drawer"),
    btnDrawerClose: $("btn-drawer-close"),
    drawer: $("drawer"),
    drawerBackdrop: $("drawer-backdrop"),
    drawerMeta: $("drawer-meta"),
    wsDot: $("ws-dot"),
    topTitle: $("top-title"),
    btnTheme: $("btn-theme"),
    btnFeed: $("btn-feed"),
    feedBadge: $("feed-badge"),
    btnNewTop: $("btn-new-top"),
    selectAgent: $("select-agent"),
    selectCwd: $("select-cwd"),
    selectFontFamily: $("select-font-family"),
    selectFontSize: $("select-font-size"),
    btnNewChat: $("btn-new-chat"),
    btnMemoryToggle: $("btn-memory-toggle"),
    dtabSessions: $("dtab-sessions"),
    dtabChannels: $("dtab-channels"),
    chCount: $("ch-count"),
    sessionSearchWrap: $("session-search-wrap"),
    inputSessionSearch: $("input-session-search"),
    sessionList: $("session-list"),
    channelList: $("channel-list"),
    metaThemeColor: $("meta-theme-color"),
    metaStatusBar: $("meta-status-bar"),
    chatScroll: $("chat-scroll"),
    chatInner: $("chat-inner"),
    welcomeEmpty: $("welcome-empty"),
    btnOpenFeedWelcome: $("btn-open-feed-welcome"),
    btnOpenHistoryWelcome: $("btn-open-history-welcome"),
    btnScrollBottom: $("btn-scroll-bottom"),
    approvalBar: $("approval-bar"),
    approvalTitle: $("approval-title"),
    approvalDetail: $("approval-detail"),
    btnApprovalDeny: $("btn-approval-deny"),
    btnApprovalAllow: $("btn-approval-allow"),
    composerMeta: $("composer-meta"),
    selectModel: $("select-model"),
    selectThinking: $("select-thinking"),
    selectPerm: $("select-perm"),
    btnCtxUsage: $("btn-ctx-usage"),
    ctxRingFg: $("ctx-ring-fg"),
    ctxUsageText: $("ctx-usage-text"),
    ctxPopover: $("ctx-popover"),
    ctxPopTitle: $("ctx-pop-title"),
    ctxPopSub: $("ctx-pop-sub"),
    btnCtxCompact: $("btn-ctx-compact"),
    btnCtxNew: $("btn-ctx-new"),
    imgStrip: $("img-strip"),
    composerForm: $("composer-form"),
    fileImage: $("file-image"),
    btnPickImg: $("btn-pick-img"),
    inputMsg: $("input-msg"),
    btnSend: $("btn-send"),
    btnStop: $("btn-stop"),
    feedSheet: $("feed-sheet"),
    feedCounter: $("feed-counter"),
    feedHeadSep: $("feed-head-sep"),
    btnFeedRefresh: $("btn-feed-refresh"),
    btnFeedClose: $("btn-feed-close"),
    feedBody: $("feed-body"),
    feedFoot: $("feed-foot"),
    btnFeedPrev: $("btn-feed-prev"),
    btnFeedFav: $("btn-feed-fav"),
    btnFeedHide: $("btn-feed-hide"),
    btnFeedNext: $("btn-feed-next"),
    btnFeedChat: $("btn-feed-chat"),
    imgLightbox: $("img-lightbox"),
    imgLightboxMeta: $("img-lightbox-meta"),
    imgLightboxDownload: $("img-lightbox-download"),
    btnLightboxClose: $("btn-lightbox-close"),
    imgLightboxStage: $("img-lightbox-stage"),
    imgLightboxImg: $("img-lightbox-img"),
    sessionMenu: $("session-menu"),
    summarySheet: $("summary-sheet"),
    summaryTitle: $("summary-title"),
    summaryBody: $("summary-body"),
    btnSummaryClose: $("btn-summary-close"),
    toast: $("lite-toast"),
  };

  // ── 全局轻量状态 ──
  const state = {
    mode: "chat", // "chat" | "channel"
    ws: null,
    wsConnected: false,
    wsReconnectDelay: 1000,
    wsTimer: null,
    bootstrap: null,
    agents: [],
    models: [],
    sessions: [],
    archivedSessions: [],
    archivedOpen: false,
    archivedLoaded: false,
    archivedLoading: false,
    archivedConfirmKey: null,
    channels: [],
    activeAgentId: "",
    activeCwd: "",
    thinkingLevel: "medium",
    currentSession: null, // { sessionId, path, title, agentId, cwd }
    currentChannel: null, // { id, name, members }
    messages: [], // [{ id, entryId, clientMessageId, turnInputEntryId, role, sender, text, thinking, inThinking, tools: [], images: [], streaming }]
    streaming: false,
    streamMsgId: null,
    streamDom: null,
    streamId: null,
    lastSeq: 0,
    lastStreamEventAt: 0,
    lastPromptSentAt: 0,
    receivedStreamChunkInTurn: false,
    streamDirty: false,
    watchdogTimer: null,
    reconcileTimer: null,
    reconciling: false,
    autoFollowBottom: true,
    contextUsage: null, // { tokens, window, percent, windowEstimated }
    compacting: false,
    sessionQuery: "",
    menuSessionPath: null,
    menuChannelId: null,
    menuConfirmKind: null, // "archive" | "delete" | "delete_channel" | null
    renamingSessionPath: null,
    renamingChannelId: null,
    channelAliases: {},
    memoryEnabled: true,
    memoryMasterEnabled: true,
    pendingImages: [], // [{ id, data, mimeType, previewUrl, sizeKb }]
    pendingFiles: [], // [{ id, name, mimeType, dataBase64, sizeKb, ext }]
    loadedMediaUrls: new Set(), // 记住用户本次已点击加载的图像，避免重绘时重新折叠
    pendingApproval: null, // { id, kind, title, detail, raw }
    feedItems: [],
    feedIdx: 0,
    feedCache: new Map(),
    feedLoaded: false,
    feedArmedAction: null, // "fav" | "hide" | null
  };

  let toastTimer = null;
  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
  }

  function uuid() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try {
      const ta = document.createElement("textarea");
      ta.value = String(text || "");
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, { credentials: "same-origin", ...opts });
    if (res.status === 401) {
      location.reload();
      throw new Error("未登录");
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) throw new Error(data?.error?.message || data?.error || `HTTP ${res.status}`);
    return data;
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function stripInternalTags(text) {
    return String(text || "")
      .replace(/<mood>[\s\S]*?<\/mood>\s*/gi, "")
      .replace(/<tool_code>[\s\S]*?<\/tool_code>\s*/gi, "")
      .trim();
  }

  // ── 路径与会话身份规范化（兼容 Windows 反斜杠/盘符大小写与 macOS/Linux） ──
  function normalizePath(p) {
    if (typeof p !== "string") return "";
    let s = p.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (/^[a-zA-Z]:\//.test(s)) s = s.toLowerCase();
    return s;
  }

  function isSameSessionRef(a, b) {
    if (!a || !b) return false;
    const aid = a.sessionId || a.id;
    const bid = b.sessionId || b.id;
    if (aid && bid && aid === bid) return true;
    const ap = normalizePath(a.sessionPath || a.path || "");
    const bp = normalizePath(b.sessionPath || b.path || "");
    return !!(ap && bp && ap === bp);
  }

  // ── 轻量安全 Markdown 渲染器（含代码块一键复制，支持局部流式更新不破坏历史代码块） ──
  let codeBlockSeq = 0;
  const codeBlockMap = new Map();
  function renderMarkdown(raw, ownedKeys = null) {
    const cleaned = stripInternalTags(raw);
    if (!cleaned) return "";
    const codeTokens = [];
    let src = cleaned.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = ++codeBlockSeq;
      const trimmed = String(code || "").replace(/\n$/, "");
      codeBlockMap.set(idx, trimmed);
      if (ownedKeys) ownedKeys.push(idx);
      const token = `\x00CODE_${codeTokens.length}\x00`;
      codeTokens.push(
        `<div class="md-code-wrap"><div class="md-code-head"><span>${escHtml(lang || "code")}</span>` +
        `<button type="button" class="md-copy-btn" data-copy-idx="${idx}">复制</button></div>` +
        `<pre><code>${escHtml(trimmed)}</code></pre></div>`
      );
      return token;
    });

    const lines = src.split(/\r?\n/);
    const out = [];
    let inUl = false;
    let inOl = false;
    let inTable = false;
    const closeLists = () => {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (inOl) { out.push("</ol>"); inOl = false; }
      if (inTable) { out.push("</tbody></table>"); inTable = false; }
    };

    const inline = (line) => {
      let s = escHtml(line);
      s = s.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
      // Markdown 图像同样遵守“点击才拉图”的极简克制原则
      s = s.replace(/!\[([^\]]*)\]\(((?:https?:\/\/|\/api\/)[^\s)]+)\)/g, (_, alt, u) => {
        const label = alt ? alt : "附带图像";
        return `<span class="media-card" style="display:block;margin:6px 0">` +
          `<button type="button" class="media-card-row" data-md-img-url="${u}" data-md-img-label="${label}">` +
          `<span class="media-card-left"><span class="media-card-title">${label}</span><span class="media-card-sub">点击加载图像</span></span>` +
          `<span class="media-card-action">查看</span></button></span>`;
      });
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
      s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
      s = s.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
      return s;
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        continue;
      }
      if (/^\x00CODE_\d+\x00$/.test(trimmed)) {
        closeLists();
        out.push(trimmed);
        continue;
      }
      const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        closeLists();
        const lvl = hm[1].length;
        out.push(`<h${lvl}>${inline(hm[2])}</h${lvl}>`);
        continue;
      }
      if (trimmed.startsWith("> ")) {
        closeLists();
        out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
        continue;
      }
      if (/^[-*+]\s+/.test(trimmed)) {
        if (inOl) { out.push("</ol>"); inOl = false; }
        if (inTable) { out.push("</tbody></table>"); inTable = false; }
        if (!inUl) { out.push("<ul>"); inUl = true; }
        out.push(`<li>${inline(trimmed.replace(/^[-*+]\s+/, ""))}</li>`);
        continue;
      }
      if (/^\d+\.\s+/.test(trimmed)) {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (inTable) { out.push("</tbody></table>"); inTable = false; }
        if (!inOl) { out.push("<ol>"); inOl = true; }
        out.push(`<li>${inline(trimmed.replace(/^\d+\.\s+/, ""))}</li>`);
        continue;
      }
      // 简易表格
      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        const cells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
        if (!inTable) {
          closeLists();
          const nextLine = (lines[i + 1] || "").trim();
          const isSep = /^\|[\s:|-]+\|$/.test(nextLine);
          out.push("<table><thead><tr>" + cells.map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>");
          inTable = true;
          if (isSep) i++;
        } else if (!/^\|[\s:|-]+\|$/.test(trimmed)) {
          out.push("<tr>" + cells.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>");
        }
        continue;
      }
      closeLists();
      out.push(`<p>${inline(line)}</p>`);
    }
    closeLists();

    let html = out.join("");
    for (let i = 0; i < codeTokens.length; i++) {
      html = html.replace(`\x00CODE_${i}\x00`, codeTokens[i]);
    }
    return html;
  }

  function formatShortTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts).slice(0, 16);
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    if (d.toDateString() === now.toDateString()) return `${hh}:${mm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
  }

  function agentDisplayName(agentId) {
    if (!agentId) return state.bootstrap?.agentName || "Hanako";
    const hit = state.agents.find((a) => a.id === agentId);
    return hit?.name || agentId;
  }

  // ── 智能贴底滚动（用户在底部时自动跟随，手动上滑查看前文时不抢手） ──
  function isNearBottom() {
    const el = els.chatScroll;
    return (el.scrollHeight - el.scrollTop - el.clientHeight) <= 84;
  }

  function syncScrollBottomBtn() {
    if (!els.btnScrollBottom) return;
    const el = els.chatScroll;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    els.btnScrollBottom.hidden = !(state.messages.length > 0 && distFromBottom > 240);
  }

  function scrollToBottom(force = false) {
    if (force || state.autoFollowBottom) {
      els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
      if (force) state.autoFollowBottom = true;
    }
    syncScrollBottomBtn();
  }

  els.chatScroll.addEventListener("scroll", () => {
    state.autoFollowBottom = isNearBottom();
    syncScrollBottomBtn();
  }, { passive: true });

  // ── 渲染聊天区（支持流式增量局部更新，保留折叠状态、彻底消灭“空回复”） ──
  let renderPending = false;
  let streamPatchPending = false;

  function scheduleRenderMessages(autoScroll = true) {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      renderMessages(autoScroll);
    });
  }

  function scheduleStreamPatch() {
    if (streamPatchPending) return;
    streamPatchPending = true;
    requestAnimationFrame(() => {
      streamPatchPending = false;
      const target = state.streamMsgId ? state.messages.find((m) => m.id === state.streamMsgId) : null;
      if (!target) return;
      if (!state.streamDom || !state.streamDom.wrap.isConnected) {
        if (!els.welcomeEmpty.hidden) {
          els.welcomeEmpty.hidden = true;
          if (els.welcomeEmpty.parentNode === els.chatInner) {
            els.chatInner.removeChild(els.welcomeEmpty);
          }
        }
        const dom = createAssistantBubbleDom(target);
        state.streamDom = dom;
        els.chatInner.appendChild(dom.wrap);
      } else {
        patchAssistantBubbleDom(state.streamDom, target);
      }
      scrollToBottom(false);
    });
  }

  function createAssistantBubbleDom(m) {
    const wrap = document.createElement("div");
    wrap.className = "msg msg-assistant";
    let senderEl = null;
    if (m.sender) {
      senderEl = document.createElement("div");
      senderEl.className = "msg-sender";
      senderEl.textContent = m.sender;
      wrap.appendChild(senderEl);
    }
    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";

    // 思考过程折叠条（默认折叠，绝不自动强制展开或合上）
    const thinkDet = document.createElement("details");
    thinkDet.className = "fold-block fold-thinking";
    thinkDet.hidden = true;
    const thinkSum = document.createElement("summary");
    const thinkBody = document.createElement("div");
    thinkBody.className = "fold-content";
    thinkDet.appendChild(thinkSum);
    thinkDet.appendChild(thinkBody);
    bubble.appendChild(thinkDet);

    // 工具调用过程折叠条（默认折叠，标题实时显示当前执行状态）
    const toolsDet = document.createElement("details");
    toolsDet.className = "fold-block fold-tools";
    toolsDet.hidden = true;
    const toolsSum = document.createElement("summary");
    const toolsBody = document.createElement("div");
    toolsBody.className = "fold-content";
    toolsDet.appendChild(toolsSum);
    toolsDet.appendChild(toolsBody);
    bubble.appendChild(toolsDet);

    // 正文 Markdown 容器
    const md = document.createElement("div");
    md.className = "md";
    md.hidden = true;
    bubble.appendChild(md);

    // 极简按需拉图容器（统一点击才拉图，零 Emoji、零花哨图标）
    const mediaStack = document.createElement("div");
    mediaStack.className = "media-stack";
    mediaStack.hidden = true;
    bubble.appendChild(mediaStack);

    // 整条回复底部轻量操作栏（复制 / 末条重试）
    const foot = document.createElement("div");
    foot.className = "msg-foot-actions";
    foot.hidden = true;
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "msg-retry-btn";
    retryBtn.hidden = true;
    retryBtn.textContent = "重试";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "msg-copy-btn";
    copyBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span>复制</span>';
    foot.appendChild(retryBtn);
    foot.appendChild(copyBtn);
    bubble.appendChild(foot);

    wrap.appendChild(bubble);
    const dom = {
      wrap,
      bubble,
      thinkDet,
      thinkSum,
      thinkBody,
      toolsDet,
      toolsSum,
      toolsBody,
      md,
      mediaStack,
      foot,
      retryBtn,
      copyBtn,
      codeKeys: [],
      mediaSig: "",
    };
    patchAssistantBubbleDom(dom, m);
    return dom;
  }

  function formatByteSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  let lightboxCurrent = { url: "", name: "hanako-image.png" };

  function openLightbox(url, metaText, downloadName) {
    if (!url || !els.imgLightbox) return;
    lightboxCurrent = { url, name: downloadName || "hanako-image.png" };
    els.imgLightboxImg.src = url;
    els.imgLightboxMeta.textContent = metaText || "生成图像";
    els.imgLightbox.hidden = false;
  }

  function closeLightbox() {
    if (!els.imgLightbox) return;
    els.imgLightbox.hidden = true;
    els.imgLightboxImg.src = "";
    lightboxCurrent = { url: "", name: "hanako-image.png" };
  }

  function isIOSDevice() {
    const ua = typeof navigator !== "undefined" ? (navigator.userAgent || "") : "";
    return /iPhone|iPad|iPod/i.test(ua) || (typeof navigator !== "undefined" && navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1);
  }

  // 原地保存原图（绝不跳离当前页：iOS HTTPS 走原生分享存相册；iOS HTTP/PWA 绝不触发 iframe/链接下载劫持，直接在本页灯箱提示长按存相册；桌面/Android 走 Blob 无跳转下载）
  async function saveOriginalImage(url, filename, btnEl = null) {
    if (!url) return;
    const safeName = String(filename || "hanako-image.png").trim() || "hanako-image.png";
    const origLabel = btnEl ? btnEl.textContent : "";
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "保存中…";
    }
    try {
      // 1. 支持原生文件分享（iOS 15+ / Android over HTTPS）-> 直接唤起系统菜单「存储图像」进相册，绝不跳页
      const canShareApi = typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function";
      if (canShareApi) {
        try {
          const resp = await fetch(url, { credentials: "same-origin" });
          if (resp.ok) {
            const blob = await resp.blob();
            const file = new File([blob], safeName, { type: blob.type || "image/png" });
            if (navigator.canShare({ files: [file] })) {
              await navigator.share({ files: [file], title: safeName });
              return;
            }
          }
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }

      // 2. iOS 局域网/专网 HTTP（或 PWA 主屏幕全屏）：iOS WebKit 会把任何 attachment/iframe 下载劫持成无返回键的全屏页！
      //    因此绝不触发浏览器下载跳转，直接在本页带「关闭」按钮的灯箱展示原图，长按图像即可原生直存“照片”相册。
      if (isIOSDevice()) {
        openLightbox(url, "长按下方图像 → 存储到“照片”", safeName);
        showToast("长按图像即可直接存储到相册");
        return;
      }

      // 3. 桌面（Windows / macOS）与 Android：Blob 对象 URL 静默下载，绝不导航离开当前页
      const resp = await fetch(url, { credentials: "same-origin" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = safeName;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        try { a.remove(); } catch { /* ignore */ }
        URL.revokeObjectURL(objUrl);
      }, 10000);
      showToast("已开始下载原图");
    } catch {
      openLightbox(url, "长按图像可存储到相册", safeName);
      showToast("请长按图像保存原图");
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origLabel || "保存原图";
      }
    }
  }

  function buildMediaCardEl(item, onToggle) {
    const card = document.createElement("div");
    card.className = "media-card";

    if (item.state === "pending") {
      const row = document.createElement("div");
      row.className = "media-card-row";
      row.setAttribute("disabled", "");
      const left = document.createElement("div");
      left.className = "media-card-left";
      const title = document.createElement("span");
      title.className = "media-card-title";
      const dot = document.createElement("span");
      dot.className = "media-pulse-dot";
      title.appendChild(dot);
      title.appendChild(document.createTextNode("正在生成图像"));
      left.appendChild(title);
      const right = document.createElement("span");
      right.className = "media-card-sub";
      right.textContent = "请稍候";
      row.appendChild(left);
      row.appendChild(right);
      card.appendChild(row);
      return card;
    }

    if (item.state === "failed") {
      const row = document.createElement("div");
      row.className = "media-card-row";
      row.setAttribute("disabled", "");
      const left = document.createElement("div");
      left.className = "media-card-left";
      const title = document.createElement("span");
      title.className = "media-card-title is-failed";
      title.textContent = "图像生成未完成";
      left.appendChild(title);
      if (item.reason) {
        const sub = document.createElement("span");
        sub.className = "media-card-sub";
        sub.textContent = item.reason;
        left.appendChild(sub);
      }
      row.appendChild(left);
      card.appendChild(row);
      return card;
    }

    const metaParts = [item.ext || "IMG", item.sizeText].filter(Boolean);
    const metaText = metaParts.join(" · ") || "原图";
    const isLoaded = state.loadedMediaUrls.has(item.url);

    if (!isLoaded) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "media-card-row";
      const left = document.createElement("div");
      left.className = "media-card-left";
      const title = document.createElement("span");
      title.className = "media-card-title";
      title.textContent = "生成图像";
      const sub = document.createElement("span");
      sub.className = "media-card-sub";
      sub.textContent = metaText;
      left.appendChild(title);
      left.appendChild(sub);
      const act = document.createElement("span");
      act.className = "media-card-action";
      act.textContent = "查看";
      btn.appendChild(left);
      btn.appendChild(act);
      btn.addEventListener("click", () => {
        act.textContent = "加载中…";
        btn.disabled = true;
        state.loadedMediaUrls.add(item.url);
        onToggle();
      });
      card.appendChild(btn);
      return card;
    }

    const fig = document.createElement("div");
    fig.className = "media-figure";
    const img = document.createElement("img");
    img.src = item.url;
    img.alt = item.label || "生成图像";
    img.decoding = "async";
    img.addEventListener("click", () => openLightbox(item.url, metaText, item.label || "hanako-image.png"));
    img.addEventListener("error", () => {
      state.loadedMediaUrls.delete(item.url);
      showToast("图像加载失败，请点击重试");
      onToggle();
    });

    const bar = document.createElement("div");
    bar.className = "media-figure-bar";
    const metaSpan = document.createElement("span");
    metaSpan.textContent = metaText;
    const acts = document.createElement("div");
    acts.className = "media-figure-actions";

    const dl = document.createElement("button");
    dl.type = "button";
    dl.className = "media-text-btn";
    dl.textContent = "保存原图";
    dl.addEventListener("click", () => {
      void saveOriginalImage(item.url, item.label || "hanako-image.png", dl);
    });

    const foldBtn = document.createElement("button");
    foldBtn.type = "button";
    foldBtn.className = "media-text-btn";
    foldBtn.textContent = "收起";
    foldBtn.addEventListener("click", () => {
      state.loadedMediaUrls.delete(item.url);
      onToggle();
    });

    acts.appendChild(dl);
    acts.appendChild(foldBtn);
    bar.appendChild(metaSpan);
    bar.appendChild(acts);
    fig.appendChild(img);
    fig.appendChild(bar);
    card.appendChild(fig);
    return card;
  }

  function renderMediaStackInto(dom, m) {
    const media = Array.isArray(m.media) ? m.media : [];
    if (media.length === 0) {
      dom.mediaStack.hidden = true;
      if (dom.mediaSig !== "") {
        dom.mediaStack.innerHTML = "";
        dom.mediaSig = "";
      }
      return;
    }
    const sig = media.map((x) => `${x.id}:${x.state}:${x.url || ""}:${state.loadedMediaUrls.has(x.url) ? 1 : 0}`).join("|");
    dom.mediaStack.hidden = false;
    if (dom.mediaSig === sig) return;
    dom.mediaSig = sig;
    dom.mediaStack.innerHTML = "";
    for (const item of media) {
      dom.mediaStack.appendChild(buildMediaCardEl(item, () => {
        dom.mediaSig = "";
        renderMediaStackInto(dom, m);
      }));
    }
  }

  function patchAssistantBubbleDom(dom, m) {
    // 1. 思考过程（默认折叠，不干扰用户的手动展开/折叠操作）
    const hasThinking = !!(m.thinking || m.inThinking);
    if (hasThinking) {
      dom.thinkDet.hidden = false;
      const len = (m.thinking || "").length;
      dom.thinkSum.textContent = m.inThinking
        ? (len > 0 ? `正在思考（${len} 字）…` : "正在思考…")
        : `思考过程（${len} 字）`;
      dom.thinkBody.textContent = m.thinking || "";
    } else {
      dom.thinkDet.hidden = true;
    }

    // 2. 工具调用过程
    const tools = Array.isArray(m.tools) ? m.tools : [];
    if (tools.length > 0) {
      dom.toolsDet.hidden = false;
      const running = tools.filter((t) => !t.done);
      dom.toolsSum.textContent = running.length > 0
        ? `正在调用工具：${running[running.length - 1].summary || running[running.length - 1].name}…`
        : `已调用 ${tools.length} 项工具`;
      dom.toolsBody.innerHTML = "";
      for (const tool of tools) {
        const row = document.createElement("div");
        row.className = "tool-row";
        const nm = document.createElement("span");
        nm.textContent = tool.summary || tool.name || "tool";
        const st = document.createElement("span");
        st.className = !tool.done ? "" : (tool.success ? "tool-status-ok" : "tool-status-err");
        st.textContent = !tool.done ? "执行中…" : (tool.success ? "完成" : (tool.error || "失败"));
        row.appendChild(nm);
        row.appendChild(st);
        dom.toolsBody.appendChild(row);
      }
    } else {
      dom.toolsDet.hidden = true;
    }

    // 3. 正文 Markdown（彻底不显示“空回复”）
    for (const oldKey of dom.codeKeys) {
      codeBlockMap.delete(oldKey);
    }
    dom.codeKeys.length = 0;

    const rendered = renderMarkdown(m.text || "", dom.codeKeys);
    if (rendered) {
      dom.md.hidden = false;
      dom.md.innerHTML = rendered;
      if (m.streaming) {
        const cur = document.createElement("span");
        cur.className = "typing-cursor";
        dom.md.appendChild(cur);
      }
    } else if (m.streaming) {
      const hasMedia = Array.isArray(m.media) && m.media.length > 0;
      if (!hasThinking && tools.length === 0 && !hasMedia) {
        dom.md.hidden = false;
        dom.md.innerHTML = '<span class="typing-hint">正在回复</span><span class="typing-cursor"></span>';
      } else {
        dom.md.hidden = true;
        dom.md.innerHTML = "";
      }
    } else {
      dom.md.hidden = true;
      dom.md.innerHTML = "";
    }
    // 4. 按需拉图生图卡片（统一点击查看，避免重绘时重复下载）
    renderMediaStackInto(dom, m);

    const plainReply = stripInternalTags(m.text || "");
    const showCopy = !m.streaming && Boolean(plainReply);
    const lastAsst = [...state.messages].reverse().find((x) => x.role === "assistant");
    const hasPriorUser = state.messages.some((x) => x.role === "user" && stripInternalTags(x.text || ""));
    const showRetry = state.mode === "chat" && !state.streaming && !m.streaming && lastAsst === m && hasPriorUser;
    dom.copyBtn.hidden = !showCopy;
    dom.copyBtn._copyText = showCopy ? plainReply : "";
    if (dom.retryBtn) dom.retryBtn.hidden = !showRetry;
    dom.foot.hidden = !(showCopy || showRetry);
    dom.bubble.classList.toggle("no-body", dom.md.hidden);
  }

  function renderMessages(forceScroll = true) {
    const inner = els.chatInner;
    state.streamDom = null;
    if (state.messages.length === 0) {
      codeBlockMap.clear();
      codeBlockSeq = 0;
      inner.innerHTML = "";
      inner.appendChild(els.welcomeEmpty);
      els.welcomeEmpty.hidden = false;
      return;
    }
    els.welcomeEmpty.hidden = true;
    codeBlockMap.clear();
    codeBlockSeq = 0;
    const frag = document.createDocumentFragment();

    for (const m of state.messages) {
      if (m.role === "assistant") {
        const dom = createAssistantBubbleDom(m);
        if (state.streamMsgId && m.id === state.streamMsgId) {
          state.streamDom = dom;
        }
        frag.appendChild(dom.wrap);
        continue;
      }

      const wrap = document.createElement("div");
      wrap.className = `msg msg-${m.role || "user"}`;
      if (m.sender) {
        const sEl = document.createElement("div");
        sEl.className = "msg-sender";
        sEl.textContent = m.sender;
        wrap.appendChild(sEl);
      }
      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";

      if (m.role === "user") {
        if (Array.isArray(m.images) && m.images.length > 0) {
          const imgBox = document.createElement("div");
          imgBox.className = "msg-user-imgs";
          for (const im of m.images) {
            const img = document.createElement("img");
            img.src = im.previewUrl || (im.data ? `data:${im.mimeType || "image/jpeg"};base64,${im.data}` : "");
            img.alt = "图片";
            imgBox.appendChild(img);
          }
          bubble.appendChild(imgBox);
        }
        const t = document.createElement("div");
        t.style.whiteSpace = "pre-wrap";
        t.textContent = m.text || "";
        bubble.appendChild(t);
      } else {
        bubble.textContent = m.text || "";
      }

      wrap.appendChild(bubble);
      frag.appendChild(wrap);
    }

    inner.innerHTML = "";
    inner.appendChild(frag);
    scrollToBottom(forceScroll);
  }

  // 事件委托：代码块一键复制 + 整条回复一键复制 + Markdown 内嵌图按需加载
  els.chatInner.addEventListener("click", (ev) => {
    const el = ev.target instanceof Element ? ev.target : null;
    if (!el) return;
    const mdImgBtn = el.closest("[data-md-img-url]");
    if (mdImgBtn) {
      const url = mdImgBtn.getAttribute("data-md-img-url");
      const label = mdImgBtn.getAttribute("data-md-img-label") || "附带图像";
      const wrapCard = mdImgBtn.closest(".media-card");
      if (url && wrapCard) {
        state.loadedMediaUrls.add(url);
        const item = { id: url, state: "ready", url, label, ext: "IMG", sizeText: "" };
        const rerenderMdImg = () => {
          const fresh = buildMediaCardEl(item, rerenderMdImg);
          wrapCard.replaceWith(fresh);
        };
        const figCard = buildMediaCardEl(item, rerenderMdImg);
        wrapCard.replaceWith(figCard);
      }
      return;
    }
    const msgRetryBtn = el.closest(".msg-retry-btn");
    if (msgRetryBtn) {
      void retryLastTurn();
      return;
    }
    const msgCopyBtn = el.closest(".msg-copy-btn");
    if (msgCopyBtn && typeof msgCopyBtn._copyText === "string" && msgCopyBtn._copyText) {
      copyToClipboard(msgCopyBtn._copyText).then((ok) => showToast(ok ? "已复制整条回复" : "复制失败"));
      return;
    }
    const btn = el.closest("[data-copy-idx]");
    if (!btn) return;
    const idx = Number(btn.getAttribute("data-copy-idx"));
    const code = codeBlockMap.get(idx);
    if (typeof code === "string") {
      copyToClipboard(code).then((ok) => showToast(ok ? "代码已复制" : "复制失败"));
    }
  });

  function stopStreamWatchdog() {
    if (state.watchdogTimer) {
      clearInterval(state.watchdogTimer);
      state.watchdogTimer = null;
    }
  }

  function startStreamWatchdog() {
    if (state.watchdogTimer) return;
    state.watchdogTimer = setInterval(() => {
      if (!state.streaming || state.mode !== "chat" || !state.currentSession) {
        stopStreamWatchdog();
        return;
      }
      const silentMs = Date.now() - (state.lastStreamEventAt || 0);
      if (silentMs < 7500) return;
      state.streamDirty = true;
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        connectWs();
      } else {
        resumeCurrentStream(false);
      }
      // 两阶段省流：先查约 1~2KB 的 /api/sessions 状态，确认服务端真停了才拉全量消息
      void reconcileCurrentSession({ checkStatusFirst: true, fetchHistoryIfIdle: true });
    }, 5000);
  }

  function setStreaming(flag) {
    state.streaming = !!flag;
    els.btnSend.hidden = state.streaming;
    els.btnStop.hidden = !state.streaming;
    if (state.contextUsage) {
      els.btnCtxCompact.disabled = !!(state.compacting || state.streaming);
    }
    if (state.streaming) {
      if (!state.lastStreamEventAt) state.lastStreamEventAt = Date.now();
      startStreamWatchdog();
    } else {
      stopStreamWatchdog();
    }
  }

  // ── 浅色 / 深色主题本地切换（采用 Hanako 暖纸 / 青夜色系，绝不改电脑端） ──
  const THEME_STORAGE_KEY = "hana_lite_theme";
  const SUN_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
  const MOON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

  function detectInitialIsDark() {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "dark") return true;
      if (saved === "light") return false;
    } catch { /* ignore */ }
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    const hex = bg.match(/^#([0-9a-f]{6})$/i);
    if (hex) {
      const n = parseInt(hex[1], 16);
      const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
      return lum < 0.5;
    }
    try {
      const hostTheme = localStorage.getItem("hana-theme") || "";
      if (/midnight|dark|deep|night/i.test(hostTheme)) return true;
    } catch { /* ignore */ }
    return false;
  }

  function applyLiteTheme(mode, persist) {
    if (mode === "light" || mode === "dark") {
      document.documentElement.setAttribute("data-lite-theme", mode);
      if (persist) {
        try { localStorage.setItem(THEME_STORAGE_KEY, mode); } catch { /* ignore */ }
      }
    }
    const isDark = mode ? mode === "dark" : detectInitialIsDark();
    els.btnTheme.innerHTML = isDark ? SUN_SVG : MOON_SVG;
    els.btnTheme.title = isDark ? "切换至浅色（暖纸）" : "切换至深色（青夜）";
    // 同步 PWA 顶部状态栏与主题色，添加到主屏幕全屏打开时与暖纸/青夜浑然一体
    if (els.metaThemeColor) {
      els.metaThemeColor.setAttribute("content", isDark ? "#383E43" : "#F8F4ED");
    }
    if (els.metaStatusBar) {
      els.metaStatusBar.setAttribute("content", isDark ? "black-translucent" : "default");
    }
  }

  // ── 新建对话记忆开关（对接 Hanako 1.6.x 原生 memoryEnabled / memoryMasterEnabled） ──
  const MEMORY_PREF_KEY = "hana_lite_memory_enabled";
  let savedMemoryPref = null;
  try {
    const rawMem = localStorage.getItem(MEMORY_PREF_KEY);
    if (rawMem === "1") savedMemoryPref = true;
    else if (rawMem === "0") savedMemoryPref = false;
  } catch { savedMemoryPref = null; }
  if (savedMemoryPref !== null) state.memoryEnabled = savedMemoryPref;

  function isAgentMemoryMasterEnabled(agentId) {
    const ag = state.agents.find((a) => a.id === agentId);
    if (ag && typeof ag.memoryMasterEnabled === "boolean") return ag.memoryMasterEnabled;
    return state.memoryMasterEnabled !== false;
  }

  function renderMemoryToggle() {
    if (!els.btnMemoryToggle) return;
    const masterOn = isAgentMemoryMasterEnabled(state.activeAgentId);
    const active = masterOn && !!state.memoryEnabled;
    els.btnMemoryToggle.classList.toggle("active", active);
    els.btnMemoryToggle.classList.toggle("is-disabled", !masterOn);
    els.btnMemoryToggle.setAttribute("aria-pressed", String(active));
    els.btnMemoryToggle.title = !masterOn
      ? "当前助手已在电脑端关闭总记忆开关"
      : (active ? "新建对话记忆：已开启（点击关闭）" : "新建对话记忆：已关闭（不写入记忆，点击开启）");
  }
  renderMemoryToggle();

  try {
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    applyLiteTheme(savedTheme === "dark" || savedTheme === "light" ? savedTheme : null, false);
  } catch {
    applyLiteTheme(null, false);
  }

  // ── 本地对话字形 / 字号调节（零流量调用系统字体栈，绝不改电脑端设置） ──
  const FONT_FAMILY_KEY = "hana_lite_font_family";
  const FONT_SIZE_KEY = "hana_lite_font_size";

  function applyTypography(family, size, persist = false) {
    const fam = ["sans", "serif", "kai"].includes(family) ? family : "sans";
    const sz = ["sm", "md", "lg", "xl"].includes(size) ? size : "md";
    document.documentElement.setAttribute("data-lite-font", fam);
    document.documentElement.setAttribute("data-lite-size", sz);
    if (els.selectFontFamily) els.selectFontFamily.value = fam;
    if (els.selectFontSize) els.selectFontSize.value = sz;
    if (persist) {
      try {
        localStorage.setItem(FONT_FAMILY_KEY, fam);
        localStorage.setItem(FONT_SIZE_KEY, sz);
      } catch { /* ignore */ }
    }
  }

  try {
    applyTypography(
      localStorage.getItem(FONT_FAMILY_KEY) || "sans",
      localStorage.getItem(FONT_SIZE_KEY) || "md",
      false
    );
  } catch {
    applyTypography("sans", "md", false);
  }

  // ── 移动端软键盘视口钉牢（防止 iOS Safari 聚焦输入框时页面上推导致输入框飞到顶部） ──
  function pinVisualViewport() {
    const vv = window.visualViewport;
    if (!vv || window.innerWidth > 900) return;
    document.documentElement.style.setProperty("--lan-vvh", `${Math.max(240, Math.round(vv.height))}px`);
    document.documentElement.style.setProperty("--lan-vvt", `${Math.max(0, Math.round(vv.offsetTop || 0))}px`);
    if (window.scrollY > 0) {
      window.scrollTo(0, 0);
    }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", pinVisualViewport);
    window.visualViewport.addEventListener("scroll", pinVisualViewport);
  }
  els.inputMsg.addEventListener("focus", () => {
    setTimeout(() => {
      pinVisualViewport();
      els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
    }, 80);
    setTimeout(pinVisualViewport, 300);
  });
  els.inputMsg.addEventListener("blur", () => {
    setTimeout(() => {
      window.scrollTo(0, 0);
      pinVisualViewport();
    }, 80);
  });

  function updateHeader() {
    if (state.mode === "channel" && state.currentChannel) {
      els.topTitle.textContent = getChannelDisplayName(state.currentChannel);
      els.composerMeta.hidden = true;
      els.ctxPopover.hidden = true;
      els.btnPickImg.hidden = true;
      els.inputMsg.placeholder = "在群聊频道中发言…";
    } else {
      els.topTitle.textContent = state.currentSession?.title || state.currentSession?.firstMessage || "Hanako";
      els.composerMeta.hidden = false;
      els.btnPickImg.hidden = false;
      els.inputMsg.placeholder = "输入消息…";
    }
    renderContextUsage();
  }

  // ── 上下文使用量展示与一键压缩（基于 Hanako 原生 WS context_usage / compact，零额外轮询流量） ──
  function formatTokenCount(n) {
    if (!Number.isFinite(n) || n < 0) return "0";
    if (n >= 1000000) return `${(n / 1000000).toFixed(2).replace(/\.?0+$/, "")}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, "")}k`;
    return String(Math.round(n));
  }

  function renderContextUsage() {
    const u = state.contextUsage;
    if (state.mode !== "chat" || !state.currentSession || !u) {
      els.btnCtxUsage.hidden = true;
      els.ctxPopover.hidden = true;
      return;
    }
    const rawPct = Number.isFinite(u.percent)
      ? u.percent
      : (Number.isFinite(u.tokens) && Number.isFinite(u.window) && u.window > 0 ? (u.tokens / u.window) * 100 : 0);
    const pct = Math.max(0, Math.min(100, rawPct));
    const pctStr = pct > 0 && pct < 10 ? pct.toFixed(1) : String(Math.round(pct));
    const circ = 43.98;
    const visualRatio = pct > 0 ? Math.max(0.04, pct / 100) : 0;
    els.ctxRingFg.setAttribute("stroke-dashoffset", (circ * (1 - visualRatio)).toFixed(2));

    els.btnCtxUsage.hidden = false;
    els.btnCtxUsage.classList.toggle("compacting", !!state.compacting);
    const isDanger = pct >= 80 || (Number.isFinite(u.tokens) && u.tokens >= 180000 && pct >= 45);
    const isWarn = !isDanger && (pct >= 55 || (Number.isFinite(u.tokens) && u.tokens >= 100000));
    els.btnCtxUsage.classList.toggle("danger", isDanger);
    els.btnCtxUsage.classList.toggle("warn", isWarn);

    if (state.compacting) {
      els.ctxUsageText.textContent = "压缩中…";
    } else if (Number.isFinite(u.tokens)) {
      els.ctxUsageText.textContent = `${pctStr}% · ${formatTokenCount(u.tokens)}`;
    } else {
      els.ctxUsageText.textContent = `${pctStr}%`;
    }

    const tokPart = Number.isFinite(u.tokens)
      ? (Number.isFinite(u.window) && u.window > 0
        ? `${formatTokenCount(u.tokens)} / ${formatTokenCount(u.window)} tokens`
        : `${formatTokenCount(u.tokens)} tokens`)
      : "未知 Token 数";
    els.ctxPopTitle.textContent = `上下文 ${pctStr}%（${tokPart}${u.windowEstimated ? " · 估算" : ""}）`;
    if (state.compacting) {
      els.ctxPopSub.textContent = "正在压缩早期对话以释放上下文空间…";
    } else if (isDanger) {
      els.ctxPopSub.textContent = "上下文已偏满，建议压缩上下文或开新对话，避免幻觉和额外开销";
    } else if (isWarn) {
      els.ctxPopSub.textContent = "当前上下文较长，可压缩历史或开新对话以节省 Token";
    } else {
      els.ctxPopSub.textContent = "上下文状态健康，长对话时可随时点此压缩";
    }
    els.btnCtxCompact.disabled = !!(state.compacting || state.streaming);
    els.btnCtxCompact.textContent = state.compacting ? "压缩中…" : "压缩上下文";
  }

  function requestContextUsage() {
    if (state.mode !== "chat" || !state.currentSession) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    try {
      state.ws.send(JSON.stringify({
        type: "context_usage",
        sessionPath: state.currentSession.path,
        ...(state.currentSession.sessionId ? { sessionId: state.currentSession.sessionId } : {}),
      }));
    } catch { /* ignore */ }
  }

  function triggerCompactContext() {
    if (state.mode !== "chat" || !state.currentSession) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      showToast("实时连接未就绪，请稍后重试");
      return;
    }
    if (state.streaming || state.compacting) return;
    state.compacting = true;
    renderContextUsage();
    try {
      state.ws.send(JSON.stringify({
        type: "compact",
        sessionPath: state.currentSession.path,
        ...(state.currentSession.sessionId ? { sessionId: state.currentSession.sessionId } : {}),
      }));
      showToast("已发起上下文压缩…");
    } catch (err) {
      state.compacting = false;
      renderContextUsage();
      showToast(`压缩请求失败：${err.message}`);
    }
  }

  const CHANNEL_ALIAS_KEY = "hana_lite_channel_aliases";
  try {
    const rawAlias = localStorage.getItem(CHANNEL_ALIAS_KEY);
    if (rawAlias) state.channelAliases = JSON.parse(rawAlias) || {};
  } catch { state.channelAliases = {}; }

  function getChannelDisplayName(ch) {
    if (!ch) return "群聊";
    return (ch.id && state.channelAliases[ch.id]) || ch.name || ch.id || "群聊";
  }

  function saveChannelAlias(channelId, nextName) {
    if (!channelId) return;
    if (nextName) state.channelAliases[channelId] = nextName;
    else delete state.channelAliases[channelId];
    try { localStorage.setItem(CHANNEL_ALIAS_KEY, JSON.stringify(state.channelAliases)); } catch { /* ignore */ }
  }

  // ── 抽屉与会话/群聊管理（三点二级菜单） ──
  function closeSessionMenu() {
    state.menuSessionPath = null;
    state.menuChannelId = null;
    state.menuConfirmKind = null;
    if (els.sessionMenu) {
      els.sessionMenu.hidden = true;
      els.sessionMenu.innerHTML = "";
    }
    for (const container of [els.sessionList, els.channelList]) {
      const expanded = container?.querySelector?.('[aria-expanded="true"]');
      if (expanded) expanded.setAttribute("aria-expanded", "false");
    }
  }

  function closeSummarySheet() {
    if (els.summarySheet) els.summarySheet.hidden = true;
  }

  function setDrawerOpen(open) {
    if (!open) {
      closeSessionMenu();
      state.renamingSessionPath = null;
      state.renamingChannelId = null;
    }
    els.drawer.classList.toggle("open", open);
    els.drawer.setAttribute("aria-hidden", String(!open));
    els.drawerBackdrop.hidden = !open;
  }

  function sortSessionsForDisplay(list) {
    return [...list].sort((a, b) => {
      const aPin = !!a.pinnedAt;
      const bPin = !!b.pinnedAt;
      if (aPin !== bPin) return aPin ? -1 : 1;
      if (aPin && bPin) {
        const ao = Number.isFinite(a.pinOrder) ? a.pinOrder : Number.MAX_SAFE_INTEGER;
        const bo = Number.isFinite(b.pinOrder) ? b.pinOrder : Number.MAX_SAFE_INTEGER;
        if (ao !== bo) return ao - bo;
      }
      return 0;
    });
  }

  function openSessionMenu(sess, anchorBtn) {
    if (!els.sessionMenu || !sess) return;
    const same = state.menuSessionPath === sess.path && !els.sessionMenu.hidden;
    closeSessionMenu();
    if (same) return;

    state.menuSessionPath = sess.path;
    state.menuConfirmKind = null;
    anchorBtn.setAttribute("aria-expanded", "true");
    renderSessionMenuContent(sess);

    els.sessionMenu.hidden = false;
    const rect = anchorBtn.getBoundingClientRect ? anchorBtn.getBoundingClientRect() : { right: 260, bottom: 180, top: 150 };
    const vw = window.innerWidth || 390;
    const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 680;
    const menuW = 160;
    const menuH = 248;
    const left = Math.max(8, Math.min(vw - menuW - 8, rect.right - menuW));
    const top = (rect.bottom + menuH > vh - 12) ? Math.max(12, rect.top - menuH) : rect.bottom + 4;
    els.sessionMenu.style.left = `${Math.round(left)}px`;
    els.sessionMenu.style.top = `${Math.round(top)}px`;
  }

  function renderSessionMenuContent(sess) {
    const menu = els.sessionMenu;
    menu.innerHTML = "";
    const addItem = (label, onClick, opts = {}) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `session-menu-item${opts.danger ? " danger" : ""}`;
      btn.setAttribute("role", "menuitem");
      btn.textContent = label;
      if (opts.disabled) btn.disabled = true;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onClick();
      });
      menu.appendChild(btn);
    };
    const addConfirmRow = (goLabel, onConfirm) => {
      const row = document.createElement("div");
      row.className = "session-menu-confirm";
      const goBtn = document.createElement("button");
      goBtn.type = "button";
      goBtn.className = "confirm-go";
      goBtn.textContent = goLabel;
      goBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeSessionMenu();
        onConfirm();
      });
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "confirm-cancel";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.menuConfirmKind = null;
        renderSessionMenuContent(sess);
      });
      row.appendChild(goBtn);
      row.appendChild(cancelBtn);
      menu.appendChild(row);
    };

    const isPinned = !!sess.pinnedAt;
    addItem(isPinned ? "取消置顶" : "置顶", () => {
      closeSessionMenu();
      void togglePinSession(sess, !isPinned);
    });
    addItem("重命名", () => {
      closeSessionMenu();
      state.renamingSessionPath = sess.path;
      renderSessionList();
    });
    addItem("摘要", () => {
      closeSessionMenu();
      void openSessionSummary(sess);
    });
    addItem("复制 Session ID", () => {
      closeSessionMenu();
      const sid = String(sess.sessionId || "").trim();
      if (!sid) {
        showToast("当前会话暂无 Session ID");
        return;
      }
      copyToClipboard(sid).then((ok) => showToast(ok ? "已复制 Session ID" : "复制失败"));
    }, { disabled: !sess.sessionId });

    const div = document.createElement("div");
    div.className = "session-menu-divider";
    menu.appendChild(div);

    if (state.menuConfirmKind === "archive") {
      addConfirmRow("确认归档", () => void archiveSession(sess));
    } else {
      addItem("归档", () => {
        state.menuConfirmKind = "archive";
        renderSessionMenuContent(sess);
      }, { danger: true });
    }

    if (state.menuConfirmKind === "delete") {
      addConfirmRow("确认删除", () => void deleteSessionPermanently(sess));
    } else {
      addItem("删除", () => {
        state.menuConfirmKind = "delete";
        renderSessionMenuContent(sess);
      }, { danger: true });
    }
  }

  function renderSessionList() {
    els.sessionList.innerHTML = "";
    const q = (state.sessionQuery || "").trim().toLowerCase();
    const sorted = sortSessionsForDisplay(state.sessions);
    const filtered = q
      ? sorted.filter((s) => {
          const hay = `${s.title || ""} ${s.firstMessage || ""} ${s.agentName || ""} ${agentDisplayName(s.agentId)}`.toLowerCase();
          return hay.includes(q);
        })
      : sorted;

    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "list-empty";
      empty.textContent = q ? "未找到匹配的历史会话" : "暂无历史会话";
      els.sessionList.appendChild(empty);
    }
    const curPath = state.mode === "chat" ? state.currentSession?.path : null;
    for (const s of filtered) {
      const row = document.createElement("div");
      const isCur = curPath && normalizePath(s.path) === normalizePath(curPath);
      row.className = `list-row${isCur ? " active" : ""}`;

      if (state.renamingSessionPath === s.path) {
        const box = document.createElement("div");
        box.className = "list-rename-row";
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "list-rename-input";
        inp.maxLength = 60;
        inp.value = s.title || s.firstMessage || "";
        inp.placeholder = "输入新标题";
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "list-rename-btn primary";
        saveBtn.textContent = "保存";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "list-rename-btn";
        cancelBtn.textContent = "取消";
        const submitRename = () => {
          const nextTitle = inp.value.trim();
          state.renamingSessionPath = null;
          if (!nextTitle || nextTitle === (s.title || "")) {
            renderSessionList();
            return;
          }
          void renameSession(s, nextTitle);
        };
        saveBtn.addEventListener("click", submitRename);
        cancelBtn.addEventListener("click", () => {
          state.renamingSessionPath = null;
          renderSessionList();
        });
        inp.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); submitRename(); }
          else if (ev.key === "Escape") { state.renamingSessionPath = null; renderSessionList(); }
        });
        box.appendChild(inp);
        box.appendChild(saveBtn);
        box.appendChild(cancelBtn);
        row.appendChild(box);
        els.sessionList.appendChild(row);
        setTimeout(() => { inp.focus(); inp.select(); }, 20);
        continue;
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "list-item";
      const title = document.createElement("div");
      title.className = "list-item-title";
      if (s.listStatus?.isStreaming) {
        const dot = document.createElement("span");
        dot.className = "list-live-dot";
        dot.title = "正在回复中";
        title.appendChild(dot);
      }
      if (s.pinnedAt) {
        const pinTag = document.createElement("span");
        pinTag.className = "list-pin-tag";
        pinTag.textContent = "置顶";
        title.appendChild(pinTag);
      }
      const titleText = document.createElement("span");
      titleText.className = "list-item-title-text";
      titleText.textContent = s.title || s.firstMessage || "未命名对话";
      title.appendChild(titleText);
      const meta = document.createElement("div");
      meta.className = "list-item-meta";
      meta.textContent = `${s.agentName || agentDisplayName(s.agentId)} · ${formatShortTime(s.modified)}`;
      btn.appendChild(title);
      btn.appendChild(meta);
      btn.addEventListener("click", () => {
        closeSessionMenu();
        setDrawerOpen(false);
        void openSession(s);
      });

      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "list-more-btn";
      moreBtn.setAttribute("aria-haspopup", "menu");
      moreBtn.setAttribute("aria-expanded", String(state.menuSessionPath === s.path));
      moreBtn.setAttribute("aria-label", "更多操作");
      moreBtn.title = "更多操作";
      moreBtn.textContent = "···";
      moreBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openSessionMenu(s, moreBtn);
      });

      row.appendChild(btn);
      row.appendChild(moreBtn);
      els.sessionList.appendChild(row);
    }

    // 抽屉列表底部极简「已归档」折叠入口（按需懒加载，零多余流量）
    if (!q) {
      const archWrap = document.createElement("div");
      archWrap.className = "archived-wrap";
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "archived-toggle";
      const countText = state.archivedLoaded ? `（${state.archivedSessions.length}）` : "";
      toggleBtn.textContent = `${state.archivedOpen ? "▾" : "▸"} 已归档会话${countText}`;
      toggleBtn.addEventListener("click", () => {
        state.archivedOpen = !state.archivedOpen;
        state.archivedConfirmKey = null;
        if (state.archivedOpen && !state.archivedLoaded) {
          void loadArchivedSessions();
        } else {
          renderSessionList();
        }
      });
      archWrap.appendChild(toggleBtn);

      if (state.archivedOpen) {
        const box = document.createElement("div");
        box.className = "archived-items";
        if (state.archivedLoading) {
          box.innerHTML = '<div class="list-empty">正在加载已归档会话…</div>';
        } else if (state.archivedSessions.length === 0) {
          box.innerHTML = '<div class="list-empty">暂无已归档会话</div>';
        } else {
          for (const a of state.archivedSessions) {
            const key = a.path || a.sessionId || "";
            const aRow = document.createElement("div");
            aRow.className = "archived-row";
            const info = document.createElement("div");
            info.className = "archived-info";
            const t = document.createElement("div");
            t.className = "archived-title";
            t.textContent = a.title || a.firstMessage || "未命名对话";
            const m = document.createElement("div");
            m.className = "archived-meta";
            m.textContent = `${a.agentName || agentDisplayName(a.agentId)} · ${formatShortTime(a.archivedAt || a.modified)}`;
            info.appendChild(t);
            info.appendChild(m);

            const acts = document.createElement("div");
            acts.className = "archived-acts";
            if (state.archivedConfirmKey === key) {
              const okBtn = document.createElement("button");
              okBtn.type = "button";
              okBtn.className = "archived-act-btn danger";
              okBtn.textContent = "确认删除";
              okBtn.addEventListener("click", () => {
                state.archivedConfirmKey = null;
                void deleteArchivedSession(a);
              });
              const cancelBtn = document.createElement("button");
              cancelBtn.type = "button";
              cancelBtn.className = "archived-act-btn";
              cancelBtn.textContent = "取消";
              cancelBtn.addEventListener("click", () => {
                state.archivedConfirmKey = null;
                renderSessionList();
              });
              acts.appendChild(okBtn);
              acts.appendChild(cancelBtn);
            } else {
              const restoreBtn = document.createElement("button");
              restoreBtn.type = "button";
              restoreBtn.className = "archived-act-btn primary";
              restoreBtn.textContent = "恢复";
              restoreBtn.addEventListener("click", () => void restoreArchivedSession(a));
              const delBtn = document.createElement("button");
              delBtn.type = "button";
              delBtn.className = "archived-act-btn danger";
              delBtn.textContent = "删除";
              delBtn.addEventListener("click", () => {
                state.archivedConfirmKey = key;
                renderSessionList();
              });
              acts.appendChild(restoreBtn);
              acts.appendChild(delBtn);
            }

            aRow.appendChild(info);
            aRow.appendChild(acts);
            box.appendChild(aRow);
          }
        }
        archWrap.appendChild(box);
      }
      els.sessionList.appendChild(archWrap);
    }
  }

  async function togglePinSession(sess, pinned) {
    if (!sess?.path && !sess?.sessionId) return;
    try {
      const data = await apiJson("/api/sessions/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(sess.path ? { path: sess.path } : {}),
          ...(sess.sessionId ? { sessionId: sess.sessionId } : {}),
          pinned: !!pinned,
        }),
      });
      sess.pinnedAt = pinned ? (data?.pinnedAt || new Date().toISOString()) : null;
      if (pinned && Number.isFinite(data?.pinOrder)) sess.pinOrder = data.pinOrder;
      else if (!pinned) sess.pinOrder = null;
      renderSessionList();
      showToast(pinned ? "已置顶该对话" : "已取消置顶");
    } catch (err) {
      showToast(`${pinned ? "置顶" : "取消置顶"}失败：${err.message}`);
    }
  }

  async function renameSession(sess, title) {
    if (!sess?.path && !sess?.sessionId) return;
    try {
      await apiJson("/api/sessions/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(sess.path ? { path: sess.path } : {}),
          ...(sess.sessionId ? { sessionId: sess.sessionId } : {}),
          title,
        }),
      });
      sess.title = title;
      if (state.mode === "chat" && state.currentSession && isSameSessionRef(state.currentSession, sess)) {
        state.currentSession.title = title;
        updateHeader();
      }
      renderSessionList();
      showToast("已重命名对话");
    } catch (err) {
      renderSessionList();
      showToast(`重命名失败：${err.message}`);
    }
  }

  async function openSessionSummary(sess) {
    if (!els.summarySheet) return;
    els.summaryTitle.textContent = sess.title || sess.firstMessage || "会话摘要";
    els.summaryBody.innerHTML = '<div class="summary-empty">正在读取摘要…</div>';
    els.summarySheet.hidden = false;
    try {
      const qs = sess.sessionId
        ? `sessionId=${encodeURIComponent(sess.sessionId)}`
        : `path=${encodeURIComponent(sess.path)}`;
      const data = await apiJson(`/api/sessions/summary?${qs}`);
      const text = typeof data?.summary === "string" ? data.summary.trim() : "";
      if (data?.hasSummary && text) {
        els.summaryBody.textContent = text;
      } else {
        els.summaryBody.innerHTML = '<div class="summary-empty">该对话暂时还没有生成摘要</div>';
      }
    } catch (err) {
      els.summaryBody.innerHTML = `<div class="summary-empty">读取摘要失败：${escHtml(err.message)}</div>`;
    }
  }

  async function archiveSession(sess) {
    if (!sess?.path) return;
    try {
      await apiJson("/api/sessions/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: sess.path,
          ...(sess.sessionId ? { sessionId: sess.sessionId } : {}),
        }),
      });
      state.sessions = state.sessions.filter((x) => !isSameSessionRef(x, sess));
      state.archivedLoaded = false;
      if (state.archivedOpen) void loadArchivedSessions();
      if (state.mode === "chat" && state.currentSession && isSameSessionRef(state.currentSession, sess)) {
        startNewChat();
      } else {
        renderSessionList();
      }
      showToast("已归档该对话");
    } catch (err) {
      showToast(`归档失败：${err.message}`);
    }
  }

  async function loadArchivedSessions() {
    state.archivedLoading = true;
    renderSessionList();
    try {
      const data = await apiJson("/api/sessions/archived");
      const list = Array.isArray(data) ? data : (Array.isArray(data?.sessions) ? data.sessions : []);
      state.archivedSessions = list.slice(0, 40);
      state.archivedLoaded = true;
    } catch (err) {
      showToast(`加载已归档会话失败：${err.message}`);
    } finally {
      state.archivedLoading = false;
      renderSessionList();
    }
  }

  async function restoreArchivedSession(sess) {
    if (!sess?.path && !sess?.sessionId) return;
    try {
      await apiJson("/api/sessions/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(sess.path ? { path: sess.path } : {}),
          ...(sess.sessionId ? { sessionId: sess.sessionId } : {}),
        }),
      });
      state.archivedSessions = state.archivedSessions.filter((x) => !isSameSessionRef(x, sess));
      showToast("已恢复该对话");
      void loadSessions();
      renderSessionList();
    } catch (err) {
      showToast(`恢复失败：${err.message}`);
    }
  }

  async function deleteArchivedSession(sess) {
    if (!sess?.path && !sess?.sessionId) return;
    try {
      await apiJson("/api/sessions/archived/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(sess.path ? { path: sess.path } : {}),
          ...(sess.sessionId ? { sessionId: sess.sessionId } : {}),
        }),
      });
      state.archivedSessions = state.archivedSessions.filter((x) => !isSameSessionRef(x, sess));
      renderSessionList();
      showToast("已彻底删除该归档对话");
    } catch (err) {
      showToast(`删除失败：${err.message}`);
    }
  }

  async function deleteSessionPermanently(sess) {
    if (!sess?.path && !sess?.sessionId) return;
    const payload = {
      ...(sess.path ? { path: sess.path } : {}),
      ...(sess.sessionId ? { sessionId: sess.sessionId } : {}),
    };
    try {
      await apiJson("/api/sessions/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      await apiJson("/api/sessions/archived/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      state.sessions = state.sessions.filter((x) => !isSameSessionRef(x, sess));
      if (state.mode === "chat" && state.currentSession && isSameSessionRef(state.currentSession, sess)) {
        startNewChat();
      } else {
        renderSessionList();
      }
      showToast("已彻底删除该对话");
    } catch (err) {
      showToast(`删除失败：${err.message}`);
    }
  }

  function openChannelMenu(ch, anchorBtn) {
    if (!els.sessionMenu || !ch) return;
    const same = state.menuChannelId === ch.id && !els.sessionMenu.hidden;
    closeSessionMenu();
    if (same) return;

    state.menuChannelId = ch.id;
    state.menuConfirmKind = null;
    anchorBtn.setAttribute("aria-expanded", "true");
    renderChannelMenuContent(ch);

    els.sessionMenu.hidden = false;
    const rect = anchorBtn.getBoundingClientRect ? anchorBtn.getBoundingClientRect() : { right: 260, bottom: 180, top: 150 };
    const vw = window.innerWidth || 390;
    const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 680;
    const menuW = 156;
    const menuH = 156;
    const left = Math.max(8, Math.min(vw - menuW - 8, rect.right - menuW));
    const top = (rect.bottom + menuH > vh - 12) ? Math.max(12, rect.top - menuH) : rect.bottom + 4;
    els.sessionMenu.style.left = `${Math.round(left)}px`;
    els.sessionMenu.style.top = `${Math.round(top)}px`;
  }

  function renderChannelMenuContent(ch) {
    const menu = els.sessionMenu;
    menu.innerHTML = "";
    const addItem = (label, onClick, opts = {}) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `session-menu-item${opts.danger ? " danger" : ""}`;
      btn.setAttribute("role", "menuitem");
      btn.textContent = label;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onClick();
      });
      menu.appendChild(btn);
    };

    addItem("重命名", () => {
      closeSessionMenu();
      state.renamingChannelId = ch.id;
      renderChannelList();
    });
    addItem("复制群聊 ID", () => {
      closeSessionMenu();
      copyToClipboard(String(ch.id || "")).then((ok) => showToast(ok ? "已复制群聊 ID" : "复制失败"));
    });

    const div = document.createElement("div");
    div.className = "session-menu-divider";
    menu.appendChild(div);

    if (state.menuConfirmKind === "delete_channel") {
      const row = document.createElement("div");
      row.className = "session-menu-confirm";
      const goBtn = document.createElement("button");
      goBtn.type = "button";
      goBtn.className = "confirm-go";
      goBtn.textContent = "确认删除";
      goBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeSessionMenu();
        void deleteChannel(ch);
      });
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "confirm-cancel";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.menuConfirmKind = null;
        renderChannelMenuContent(ch);
      });
      row.appendChild(goBtn);
      row.appendChild(cancelBtn);
      menu.appendChild(row);
    } else {
      addItem("删除群聊", () => {
        state.menuConfirmKind = "delete_channel";
        renderChannelMenuContent(ch);
      }, { danger: true });
    }
  }

  async function renameChannel(ch, nextName) {
    if (!ch?.id || !nextName) return;
    // 优先尝试官方接口（兼容未来版本），若当前宿主暂未提供服务端改名则持久化为本地群聊备注名
    let syncedServer = false;
    try {
      const res = await fetch(`/api/channels/${encodeURIComponent(ch.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nextName }),
      });
      if (res.ok) {
        syncedServer = true;
        ch.name = nextName;
        saveChannelAlias(ch.id, "");
      }
    } catch { /* ignore */ }
    if (!syncedServer) {
      saveChannelAlias(ch.id, nextName);
    }
    if (state.mode === "channel" && state.currentChannel?.id === ch.id) {
      updateHeader();
    }
    renderChannelList();
    showToast(syncedServer ? "已重命名群聊" : "已重命名群聊（本地显示）");
  }

  async function deleteChannel(ch) {
    if (!ch?.id) return;
    try {
      await apiJson(`/api/channels/${encodeURIComponent(ch.id)}`, { method: "DELETE" });
      saveChannelAlias(ch.id, "");
      state.channels = state.channels.filter((x) => x.id !== ch.id);
      if (state.mode === "channel" && state.currentChannel?.id === ch.id) {
        startNewChat();
      } else {
        renderChannelList();
      }
      showToast("已删除该群聊");
    } catch (err) {
      showToast(`删除群聊失败：${err.message}`);
    }
  }

  function renderChannelList() {
    els.channelList.innerHTML = "";
    els.chCount.textContent = state.channels.length ? `(${state.channels.length})` : "";
    if (!state.channels.length) {
      els.channelList.innerHTML = '<div class="list-empty">暂无群聊频道</div>';
      return;
    }
    const curId = state.mode === "channel" ? state.currentChannel?.id : null;
    for (const ch of state.channels) {
      const row = document.createElement("div");
      row.className = `list-row${ch.id === curId ? " active" : ""}`;

      if (state.renamingChannelId === ch.id) {
        const box = document.createElement("div");
        box.className = "list-rename-row";
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "list-rename-input";
        inp.maxLength = 40;
        inp.value = getChannelDisplayName(ch);
        inp.placeholder = "输入群聊名称";
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "list-rename-btn primary";
        saveBtn.textContent = "保存";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "list-rename-btn";
        cancelBtn.textContent = "取消";
        const submitRename = () => {
          const next = inp.value.trim();
          state.renamingChannelId = null;
          if (!next || next === getChannelDisplayName(ch)) {
            renderChannelList();
            return;
          }
          void renameChannel(ch, next);
        };
        saveBtn.addEventListener("click", submitRename);
        cancelBtn.addEventListener("click", () => {
          state.renamingChannelId = null;
          renderChannelList();
        });
        inp.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); submitRename(); }
          else if (ev.key === "Escape") { state.renamingChannelId = null; renderChannelList(); }
        });
        box.appendChild(inp);
        box.appendChild(saveBtn);
        box.appendChild(cancelBtn);
        row.appendChild(box);
        els.channelList.appendChild(row);
        setTimeout(() => { inp.focus(); inp.select(); }, 20);
        continue;
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "list-item";

      const title = document.createElement("div");
      title.className = "list-item-title";
      const titleText = document.createElement("span");
      titleText.className = "list-item-title-text";
      titleText.textContent = getChannelDisplayName(ch);
      title.appendChild(titleText);
      if (Number.isFinite(ch.newMessageCount) && ch.newMessageCount > 0) {
        const badge = document.createElement("span");
        badge.className = "list-unread-badge";
        badge.textContent = ch.newMessageCount > 99 ? "99+" : String(ch.newMessageCount);
        title.appendChild(badge);
      }

      const memberNames = Array.isArray(ch.members) && ch.members.length > 0
        ? ch.members.map((id) => agentDisplayName(id)).join("、")
        : "暂无成员";
      const timePart = ch.lastTimestamp ? ` · ${formatShortTime(ch.lastTimestamp)}` : "";
      const meta = document.createElement("div");
      meta.className = "list-item-meta";
      meta.textContent = `${memberNames}${timePart}`;

      btn.appendChild(title);
      btn.appendChild(meta);
      btn.addEventListener("click", () => {
        closeSessionMenu();
        setDrawerOpen(false);
        void openChannel(ch);
      });

      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "list-more-btn";
      moreBtn.setAttribute("aria-haspopup", "menu");
      moreBtn.setAttribute("aria-expanded", String(state.menuChannelId === ch.id));
      moreBtn.setAttribute("aria-label", "更多操作");
      moreBtn.title = "更多操作";
      moreBtn.textContent = "···";
      moreBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openChannelMenu(ch, moreBtn);
      });

      row.appendChild(btn);
      row.appendChild(moreBtn);
      els.channelList.appendChild(row);
    }
  }

  // ── 解析历史消息（兼容字符串 content 与结构化 blocks/items） ──
  function extractMessageText(m) {
    if (typeof m.text === "string" && m.text) return m.text;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .filter((b) => b && (b.type === "text" || typeof b.text === "string"))
        .map((b) => b.text || "")
        .join("\n");
    }
    if (Array.isArray(m.blocks)) {
      return m.blocks
        .filter((b) => b && b.type === "text")
        .map((b) => b.source || b.text || "")
        .join("\n");
    }
    return "";
  }

  function extractThinking(m) {
    if (typeof m.thinking === "string" && m.thinking) return m.thinking;
    if (Array.isArray(m.content)) {
      return m.content
        .filter((b) => b && (b.type === "thinking" || b.type === "reasoning"))
        .map((b) => b.thinking || b.text || "")
        .join("\n");
    }
    return "";
  }

  function extractTools(m) {
    const out = [];
    const seen = new Set();
    const pushTool = (t) => {
      if (!t || typeof t !== "object") return;
      const id = t.id || t.toolCallId || "";
      if (id && seen.has(id)) return;
      if (id) seen.add(id);
      const done = t.status === "running" || t.done === false ? false : true;
      const success = done ? (t.success !== false && t.status !== "failed" && !t.isError) : false;
      out.push({
        id: id || uuid(),
        name: t.name || "工具",
        summary: t.summary || t.name || "工具",
        done,
        success,
        ...(t.error ? { error: String(t.error) } : {}),
      });
    };
    if (Array.isArray(m.toolCalls)) {
      for (const tc of m.toolCalls) pushTool(tc);
    }
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b && (b.type === "toolCall" || b.type === "tool_use")) pushTool(b);
      }
    }
    if (Array.isArray(m.blocks)) {
      for (const b of m.blocks) {
        if (b && b.type === "tool_group" && Array.isArray(b.tools)) {
          for (const t of b.tools) pushTool(t);
        }
      }
    }
    return out;
  }

  function extractUserImages(m) {
    const imgs = [];
    if (Array.isArray(m.images)) {
      for (const im of m.images) {
        if (im && (im.previewUrl || im.data)) imgs.push(im);
      }
    }
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b && b.type === "image" && b.data) {
          imgs.push({ data: b.data, mimeType: b.mimeType || "image/jpeg" });
        }
      }
    }
    return imgs;
  }

  const IMAGE_EXT_SET = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp"]);

  function normalizeMediaBlock(b) {
    if (!b || typeof b !== "object") return null;
    if (b.type === "media_generation") {
      if (b.kind && b.kind !== "image") return null;
      const failed = b.status === "failed" || b.status === "error";
      return {
        id: b.taskId || uuid(),
        taskId: b.taskId || "",
        state: failed ? "failed" : "pending",
        reason: failed ? String(b.reason || b.error || "请稍后重试").slice(0, 80) : "",
      };
    }
    if (b.type === "file") {
      const ext = String(b.ext || b.resource?.ext || "").replace(/^\./, "").toLowerCase();
      const isImg = b.kind === "image" || b.resource?.kind === "image" || IMAGE_EXT_SET.has(ext) || /^image\//i.test(String(b.mimeType || b.resource?.mime || ""));
      if (!isImg) return null;
      const url = b.resource?.links?.content
        || (b.resource?.resourceId ? `/api/resources/${encodeURIComponent(b.resource.resourceId)}/content` : "")
        || (b.fileId ? `/api/resources/${encodeURIComponent(`res_${b.fileId}`)}/content` : "");
      if (!url) return null;
      return {
        id: b.fileId || b.resource?.resourceId || uuid(),
        replacesTaskId: b.replacesTaskId || "",
        state: "ready",
        url,
        label: b.label || b.resource?.displayName || "生成图像",
        ext: (ext || "IMG").toUpperCase(),
        sizeText: formatByteSize(Number(b.size || b.resource?.size || 0)),
      };
    }
    return null;
  }

  function upsertMediaItem(list, item) {
    if (!item) return;
    if (item.replacesTaskId) {
      const idx = list.findIndex((x) => x.taskId && x.taskId === item.replacesTaskId);
      if (idx >= 0) {
        list[idx] = item;
        return;
      }
    }
    const existingIdx = list.findIndex((x) => (item.id && x.id === item.id) || (item.taskId && x.taskId === item.taskId));
    if (existingIdx >= 0) {
      list[existingIdx] = item;
    } else {
      list.push(item);
    }
  }

  // 解析并合并同回合连续的 assistant 记录（把“思考+工具+生图块”和“最终正文”合入同一气泡，彻底杜绝空回复碎片）
  function parseHistoryMessages(rawMsgs, rawBlocks = []) {
    const blocksByMsgIdx = new Map();
    const trailingBlocks = [];
    if (Array.isArray(rawBlocks)) {
      for (const b of rawBlocks) {
        const item = normalizeMediaBlock(b);
        if (!item) continue;
        if (Number.isInteger(b.afterIndex) && b.afterIndex >= 0 && b.afterIndex < rawMsgs.length) {
          const arr = blocksByMsgIdx.get(b.afterIndex) || [];
          arr.push(item);
          blocksByMsgIdx.set(b.afterIndex, arr);
        } else {
          trailingBlocks.push(item);
        }
      }
    }

    const mapped = [];
    for (let idx = 0; idx < rawMsgs.length; idx++) {
      const m = rawMsgs[idx];
      if (!m || (m.role !== "user" && m.role !== "assistant")) continue;
      const attachedMedia = blocksByMsgIdx.get(idx) || [];

      if (m.role === "user") {
        const displayText = typeof m.displayText === "string" && m.displayText.trim()
          ? m.displayText
          : extractMessageText(m);
        const images = extractUserImages(m);
        if (!stripInternalTags(displayText) && images.length === 0) continue;
        mapped.push({
          id: m.id || m.entryId || uuid(),
          entryId: m.entryId || null,
          clientMessageId: m.clientMessageId || null,
          role: "user",
          text: displayText,
          images,
        });
        if (attachedMedia.length > 0) {
          const mediaList = [];
          for (const it of attachedMedia) upsertMediaItem(mediaList, it);
          mapped.push({
            id: `media_${uuid()}`,
            role: "assistant",
            text: "",
            thinking: "",
            inThinking: false,
            tools: [],
            media: mediaList,
            streaming: false,
          });
        }
        continue;
      }

      const text = extractMessageText(m);
      const thinking = extractThinking(m);
      const tools = extractTools(m);
      const cleanText = stripInternalTags(text);
      if (!cleanText && !thinking && tools.length === 0 && attachedMedia.length === 0) continue;

      const prev = mapped[mapped.length - 1];
      const turnId = m.turnInputEntryId || null;
      const canMergeWithPrev = !!(
        prev &&
        prev.role === "assistant" &&
        (!prev.turnInputEntryId || !turnId || prev.turnInputEntryId === turnId)
      );

      if (canMergeWithPrev) {
        if (thinking) {
          prev.thinking = prev.thinking ? `${prev.thinking}\n\n${thinking}` : thinking;
        }
        if (tools.length > 0) {
          const existingIds = new Set(prev.tools.map((x) => x.id).filter(Boolean));
          for (const tool of tools) {
            if (!tool.id || !existingIds.has(tool.id)) {
              prev.tools.push(tool);
              if (tool.id) existingIds.add(tool.id);
            }
          }
        }
        if (attachedMedia.length > 0) {
          if (!Array.isArray(prev.media)) prev.media = [];
          for (const it of attachedMedia) upsertMediaItem(prev.media, it);
        }
        if (cleanText) {
          prev.text = prev.text ? `${prev.text}\n\n${text}` : text;
        }
        if (m.entryId) prev.entryId = m.entryId;
        if (!prev.turnInputEntryId && turnId) prev.turnInputEntryId = turnId;
      } else {
        const mediaList = [];
        for (const it of attachedMedia) upsertMediaItem(mediaList, it);
        mapped.push({
          id: m.id || m.entryId || uuid(),
          entryId: m.entryId || null,
          turnInputEntryId: turnId,
          role: "assistant",
          text,
          thinking,
          inThinking: false,
          tools,
          media: mediaList,
          streaming: false,
        });
      }
    }

    if (trailingBlocks.length > 0) {
      let lastAsst = [...mapped].reverse().find((x) => x.role === "assistant");
      if (!lastAsst) {
        lastAsst = { id: `media_${uuid()}`, role: "assistant", text: "", thinking: "", inThinking: false, tools: [], media: [], streaming: false };
        mapped.push(lastAsst);
      }
      if (!Array.isArray(lastAsst.media)) lastAsst.media = [];
      for (const it of trailingBlocks) upsertMediaItem(lastAsst.media, it);
    }
    return mapped;
  }

  function messagesFingerprint(list) {
    if (!Array.isArray(list) || list.length === 0) return "0";
    return list.map((m) => (
      `${m.role}:${(m.text || "").length}:${(m.thinking || "").length}:${(m.tools || []).length}:${(m.media || []).map((x) => `${x.id}:${x.state}`).join(",")}:${m.streaming ? 1 : 0}:${(m.text || "").slice(-24)}`
    )).join("|");
  }

  function resetStreamTracking() {
    state.streamMsgId = null;
    state.streamDom = null;
    state.streamId = null;
    state.lastSeq = 0;
    state.lastStreamEventAt = 0;
    state.receivedStreamChunkInTurn = false;
    state.streamDirty = false;
    clearTimeout(state.reconcileTimer);
    state.reconcileTimer = null;
  }

  async function openSession(sess) {
    state.mode = "chat";
    state.currentSession = sess;
    state.currentChannel = null;
    if (sess.agentId) {
      state.activeAgentId = sess.agentId;
      els.selectAgent.value = sess.agentId;
    }
    resetStreamTracking();
    state.contextUsage = null;
    state.compacting = false;
    setStreaming(false);
    state.autoFollowBottom = true;
    updateHeader();
    renderSessionList();
    renderChannelList();

    els.chatInner.innerHTML = '<div class="feed-loading">正在加载对话…</div>';
    try {
      const data = await apiJson(`/api/sessions/messages?path=${encodeURIComponent(sess.path)}`);
      if (!isSameSessionRef(state.currentSession, sess)) return;
      const rawMsgs = Array.isArray(data.messages) ? data.messages : [];
      const rawBlocks = Array.isArray(data.blocks) ? data.blocks : [];
      state.messages = parseHistoryMessages(rawMsgs, rawBlocks);
      renderMessages(true);
      void loadModels(sess.path);
      void loadThinkingLevel(sess.path);
      requestContextUsage();

      // 若该会话在电脑端正处于回复中，立即接入实时续传流
      if (sess.listStatus?.isStreaming) {
        setStreaming(true);
        state.lastStreamEventAt = Date.now();
        resumeCurrentStream(true);
      }
    } catch (err) {
      showToast(`加载会话失败：${err.message}`);
      state.messages = [];
      renderMessages(false);
    }
  }

  function startNewChat() {
    state.mode = "chat";
    state.currentSession = null;
    state.currentChannel = null;
    state.messages = [];
    resetStreamTracking();
    state.contextUsage = null;
    state.compacting = false;
    setStreaming(false);
    state.autoFollowBottom = true;
    state.activeCwd = els.selectCwd.value || state.bootstrap?.homeFolder || "";
    updateHeader();
    renderSessionList();
    renderChannelList();
    renderMessages(false);
    void loadThinkingLevel("");
    els.inputMsg.focus();
  }

  // ── 群聊 / 频道（完整兼容 Hanako 1.6.x entries { actor, speaker, item } 与旧版 messages） ──
  function parseChannelEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    const item = entry.item && typeof entry.item === "object" ? entry.item : null;
    const speakerKind = entry.speaker?.kind || entry.actor || "";
    const speakerId = entry.speaker?.id || entry.sender || entry.author || "";
    const isSys = speakerKind === "system" || speakerId === "system" || item?.kind === "system";
    const isUser = !isSys && (
      speakerKind === "user" ||
      speakerId === "owner" ||
      speakerId === "user" ||
      (state.bootstrap?.userName && speakerId === state.bootstrap.userName)
    );

    let text = "";
    const media = [];
    if (item) {
      if (typeof item.text === "string" && item.text) {
        text = item.text;
      } else if (typeof item.body === "string" && item.body) {
        text = item.body;
      } else if (typeof item.summary === "string" && item.summary) {
        text = item.summary;
      } else if (item.kind === "image" || item.kind === "file") {
        const url = item.fileRef?.url
          || item.resource?.links?.content
          || item.url
          || (item.resource?.resourceId ? `/api/resources/${encodeURIComponent(item.resource.resourceId)}/content` : "");
        const ext = String(item.ext || item.fileRef?.ext || item.name?.split(".").pop() || "IMG").replace(/^\./, "").toUpperCase();
        const isImg = item.kind === "image" || item.fileRef?.kind === "image" || IMAGE_EXT_SET.has(ext.toLowerCase());
        if (isImg && url) {
          media.push({
            id: entry.id || uuid(),
            state: "ready",
            url,
            label: item.name || item.label || "群聊图像",
            ext,
            sizeText: formatByteSize(Number(item.size || item.fileRef?.size || 0)),
          });
        } else {
          text = `[附件：${item.name || item.label || "文件"}]`;
        }
      } else if (item.kind === "sticker") {
        text = `[表情${item.label || item.name ? `：${item.label || item.name}` : ""}]`;
      } else if (item.kind === "proposal" && item.title) {
        text = `[提案] ${item.title}`;
      }
    } else {
      text = entry.body || entry.text || (Array.isArray(entry.items) ? entry.items.map((x) => x.text || "").join("\n") : "");
    }

    if (!stripInternalTags(text) && media.length === 0) return null;
    return {
      id: entry.id || entry.sourceEntryId || uuid(),
      sourceEntryId: entry.sourceEntryId || entry.id || null,
      role: isSys ? "system" : (isUser ? "user" : "assistant"),
      sender: isSys || isUser ? "" : agentDisplayName(speakerId),
      text,
      thinking: "",
      inThinking: false,
      tools: [],
      media,
      streaming: false,
    };
  }

  function appendChannelEntries(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return false;
    let changed = false;
    for (const raw of entries) {
      const parsed = parseChannelEntry(raw);
      if (!parsed) continue;
      const dup = state.messages.some((m) =>
        (parsed.id && m.id === parsed.id) ||
        (parsed.sourceEntryId && m.sourceEntryId && m.sourceEntryId === parsed.sourceEntryId && m.text === parsed.text)
      );
      if (dup) continue;
      state.messages.push(parsed);
      changed = true;
    }
    return changed;
  }

  async function openChannel(ch) {
    state.mode = "channel";
    state.currentChannel = ch;
    state.currentSession = null;
    resetStreamTracking();
    state.contextUsage = null;
    state.compacting = false;
    setStreaming(false);
    state.autoFollowBottom = true;
    updateHeader();
    renderSessionList();
    renderChannelList();

    els.chatInner.innerHTML = '<div class="feed-loading">正在加载频道消息…</div>';
    try {
      const data = await apiJson(`/api/channels/${encodeURIComponent(ch.id)}?limit=40`);
      if (state.mode !== "channel" || state.currentChannel?.id !== ch.id) return;
      const list = Array.isArray(data.entries) ? data.entries : (Array.isArray(data.messages) ? data.messages : []);
      state.messages = list.map(parseChannelEntry).filter(Boolean);
      renderMessages(true);
      const last = list[list.length - 1];
      if (last) {
        apiJson(`/api/channels/${encodeURIComponent(ch.id)}/read`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            timestamp: last.occurredAt || last.timestamp || new Date().toISOString(),
            ...(last.sourceEntryId ? { messageId: last.sourceEntryId } : {}),
          }),
        }).catch(() => {});
      }
    } catch (err) {
      showToast(`加载频道失败：${err.message}`);
      state.messages = [];
      renderMessages(false);
    }
  }

  // ── WebSocket 实时流式连接（含原生 resume_stream 断线续传 + 弱网/切后台自动对账） ──
  function resumeCurrentStream(fromStart = false) {
    if (state.mode !== "chat" || !state.currentSession) return;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
    try {
      state.ws.send(JSON.stringify({
        type: "resume_stream",
        sessionPath: state.currentSession.path,
        ...(state.currentSession.sessionId ? { sessionId: state.currentSession.sessionId } : {}),
        streamId: state.streamId || null,
        sinceSeq: fromStart ? 0 : (state.lastSeq || 0),
      }));
    } catch { /* ignore */ }
  }

  function connectWs(forceReconnect = false) {
    if (!forceReconnect && state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (forceReconnect && state.ws) {
      try {
        state.ws.onclose = null;
        state.ws.close();
      } catch { /* ignore */ }
      state.ws = null;
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;

    ws.onopen = () => {
      if (state.ws !== ws) return;
      const wasDisconnected = !state.wsConnected;
      state.wsConnected = true;
      state.wsReconnectDelay = 1000;
      els.wsDot.className = "ws-dot online";
      els.drawerMeta.textContent = "已实时连接";
      // 重连成功后，自动续传当前会话流并按需向后端对账，杜绝弱网丢帧或半路卡住
      if (state.mode === "chat" && state.currentSession) {
        if (wasDisconnected) {
          state.streamDirty = true;
        }
        if (state.streaming) {
          resumeCurrentStream(false);
        }
        if (wasDisconnected) {
          void reconcileCurrentSession({ checkStatusFirst: true, fetchHistoryIfIdle: true });
        }
        requestContextUsage();
      }
    };

    ws.onclose = () => {
      if (state.ws !== ws) return;
      state.wsConnected = false;
      if (state.streaming) state.streamDirty = true;
      els.wsDot.className = "ws-dot err";
      els.drawerMeta.textContent = "连接已断开，重连中…";
      clearTimeout(state.wsTimer);
      state.wsTimer = setTimeout(() => {
        state.wsReconnectDelay = Math.min(8000, state.wsReconnectDelay * 1.5);
        connectWs();
      }, state.wsReconnectDelay);
    };

    ws.onerror = () => {
      els.wsDot.className = "ws-dot err";
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      handleWsEvent(msg);
    };
  }

  function ensureStreamMessage() {
    let target = state.streamMsgId ? state.messages.find((m) => m.id === state.streamMsgId) : null;
    if (!target) {
      target = {
        id: `stream_${uuid()}`,
        role: "assistant",
        text: "",
        thinking: "",
        inThinking: false,
        tools: [],
        media: [],
        streaming: true,
      };
      state.streamMsgId = target.id;
      state.streamDom = null;
      state.messages.push(target);
    }
    return target;
  }

  function isForCurrentSession(msg) {
    if (state.mode !== "chat" || !state.currentSession) return false;
    return isSameSessionRef(msg, state.currentSession);
  }

  // 序列号去重（防止 resume_stream 回放重复拼接字符）
  function acceptStreamEvent(msg) {
    if (typeof msg.streamId === "string" && msg.streamId.trim()) {
      const sid = msg.streamId.trim();
      if (state.streamId && state.streamId !== sid) {
        state.lastSeq = 0;
      }
      state.streamId = sid;
    }
    if (Number.isFinite(msg.seq)) {
      if (msg.seq <= state.lastSeq) return false;
      state.lastSeq = msg.seq;
    }
    state.lastStreamEventAt = Date.now();
    state.receivedStreamChunkInTurn = true;
    return true;
  }

  function finishStreamingTurn(forceReconcile = false) {
    const target = state.streamMsgId ? state.messages.find((m) => m.id === state.streamMsgId) : null;
    const prevStreamDom = state.streamDom;
    const needHistoryPull = !!(forceReconcile || state.streamDirty || !state.receivedStreamChunkInTurn);
    const hasSessionInList = state.currentSession
      ? state.sessions.some((s) => isSameSessionRef(s, state.currentSession))
      : true;
    state.streamMsgId = null;
    state.streamDom = null;
    state.receivedStreamChunkInTurn = false;
    state.streamDirty = false;
    setStreaming(false);
    if (target) {
      target.streaming = false;
      target.inThinking = false;
      if (Array.isArray(target.tools)) {
        for (const tool of target.tools) {
          if (!tool.done) {
            tool.done = true;
            tool.success = true;
          }
        }
      }
      if (prevStreamDom && prevStreamDom.wrap.isConnected) {
        patchAssistantBubbleDom(prevStreamDom, target);
      }
    }
    // 正常顺畅流完的已有会话不重复拉取全量历史，省掉弱网冗余流量
    if (!hasSessionInList) {
      void loadSessions();
    }
    if (state.mode === "chat" && state.currentSession) {
      setTimeout(() => requestContextUsage(), 350);
    }
    if (needHistoryPull && state.mode === "chat" && state.currentSession) {
      clearTimeout(state.reconcileTimer);
      state.reconcileTimer = setTimeout(() => {
        void reconcileCurrentSession({ checkStatusFirst: false, fetchHistoryIfIdle: true });
      }, 280);
    }
  }

  // 两阶段省流对账：优先仅请求轻量 /api/sessions (~1~2KB)，仅在确认已结束或需补全时才拉 /api/sessions/messages
  async function reconcileCurrentSession(opts = {}) {
    const { checkStatusFirst = true, fetchHistoryIfIdle = true } = typeof opts === "boolean"
      ? { checkStatusFirst: opts, fetchHistoryIfIdle: true }
      : opts;
    if (state.reconciling || state.mode !== "chat" || !state.currentSession?.path) return;
    const targetSession = state.currentSession;
    state.reconciling = true;
    try {
      let serverIsStreaming = null;
      if (checkStatusFirst) {
        const sessData = await apiJson("/api/sessions").catch(() => null);
        if (!isSameSessionRef(state.currentSession, targetSession)) return;
        if (sessData) {
          const list = Array.isArray(sessData) ? sessData : (Array.isArray(sessData.sessions) ? sessData.sessions : []);
          if (list.length > 0) {
            state.sessions = list.slice(0, 40);
            renderSessionList();
            const hit = list.find((s) => isSameSessionRef(s, targetSession));
            if (hit && hit.listStatus && typeof hit.listStatus.isStreaming === "boolean") {
              serverIsStreaming = hit.listStatus.isStreaming;
              state.currentSession.listStatus = hit.listStatus;
            }
          }
        }
        // 情况 A：服务端仍在生成中 -> 只发 100 字节的 resume_stream 续传指令，绝不拉取全量历史！
        if (serverIsStreaming === true) {
          setStreaming(true);
          state.lastStreamEventAt = Date.now();
          resumeCurrentStream(false);
          return;
        }
      }

      // 情况 B：服务端已结束（或仅在发生断连/切后台/中止后按需补全）
      const justSentPrompt = state.streaming && !state.receivedStreamChunkInTurn && (Date.now() - state.lastPromptSentAt < 4500);
      if (justSentPrompt && serverIsStreaming === false) {
        return;
      }
      if (state.streaming && checkStatusFirst && serverIsStreaming !== false && (Date.now() - state.lastStreamEventAt < 1500)) {
        return;
      }

      if (fetchHistoryIfIdle) {
        const msgData = await apiJson(`/api/sessions/messages?path=${encodeURIComponent(targetSession.path)}`);
        if (!isSameSessionRef(state.currentSession, targetSession)) return;
        const rawMsgs = Array.isArray(msgData?.messages) ? msgData.messages : [];
        const rawBlocks = Array.isArray(msgData?.blocks) ? msgData.blocks : [];
        const serverMsgs = parseHistoryMessages(rawMsgs, rawBlocks);
        if (serverMsgs.length > 0 || !state.streaming) {
          const curFp = messagesFingerprint(state.messages);
          const srvFp = messagesFingerprint(serverMsgs);
          if (curFp !== srvFp) {
            state.messages = serverMsgs;
            state.streamMsgId = null;
            state.streamDom = null;
            renderMessages(false);
          }
        }
      }
      if (state.streaming && (serverIsStreaming === false || !checkStatusFirst)) {
        state.streamMsgId = null;
        state.streamDom = null;
        state.receivedStreamChunkInTurn = false;
        state.streamDirty = false;
        setStreaming(false);
      }
    } catch {
      /* 弱网偶发失败静默忽略，下次看门狗或重连再同步 */
    } finally {
      state.reconciling = false;
    }
  }

  function handleWsEvent(msg) {
    if (!msg || typeof msg !== "object") return;
    const t = msg.type;

    // 1. 权限与操作审批事件（跨会话全局提醒）
    if (t === "pending_decision_upserted" && msg.decision) {
      showApproval(msg.decision);
      return;
    }
    if (t === "pending_decision_settled" || t === "node_operation_approval_resolved") {
      const resolvedId = msg.id || msg.confirmId || msg.decision?.id;
      if (state.pendingApproval && (!resolvedId || state.pendingApproval.id === resolvedId)) {
        hideApproval();
      }
      return;
    }

    // 2. 群聊新消息实时推送（兼容 1.6.x entries 与旧版 message 格式）
    if ((t === "channel_new_message" || t === "channel_entries_updated") && msg.channelName) {
      if (state.mode === "channel" && state.currentChannel?.id === msg.channelName) {
        let changed = false;
        if (Array.isArray(msg.entries) && msg.entries.length > 0) {
          changed = appendChannelEntries(msg.entries);
        } else if (msg.message) {
          changed = appendChannelEntries([msg.message]);
        }
        if (changed) {
          scheduleRenderMessages(false);
        }
      }
      return;
    }

    // 3. 全局会话列表状态更新（含电脑端/其他端流式起止状态广播）
    if (t === "session_list_status" && msg.listStatus) {
      const hit = state.sessions.find((s) => isSameSessionRef(s, msg));
      if (hit) {
        hit.listStatus = msg.listStatus;
        renderSessionList();
      }
      if (isForCurrentSession(msg)) {
        state.currentSession.listStatus = msg.listStatus;
        if (msg.listStatus.isStreaming === false && state.streaming) {
          finishStreamingTurn(false);
        } else if (msg.listStatus.isStreaming === true && !state.streaming) {
          setStreaming(true);
          state.lastStreamEventAt = Date.now();
          resumeCurrentStream(false);
        }
      }
      return;
    }

    // 4. 以下仅处理当前打开会话的事件
    if (!isForCurrentSession(msg)) return;

    // 上下文使用量实时更新（~90 字节，零额外带宽负担）
    if (t === "context_usage") {
      const prev = state.contextUsage || {};
      const nextWindow = msg.contextWindow != null ? msg.contextWindow : (prev.window ?? null);
      const nextTokens = msg.tokens != null ? msg.tokens : (prev.tokens ?? null);
      const nextPct = msg.percent != null ? msg.percent : (prev.percent ?? null);
      if (nextTokens != null || nextWindow != null || nextPct != null) {
        state.contextUsage = {
          tokens: nextTokens,
          window: nextWindow,
          percent: nextPct,
          windowEstimated: msg.contextWindow != null ? msg.contextWindowEstimated === true : !!prev.windowEstimated,
        };
        renderContextUsage();
      }
      return;
    }

    if (t === "compaction_lifecycle_start") {
      state.compacting = true;
      renderContextUsage();
      return;
    }

    if (t === "compaction_lifecycle_end") {
      state.compacting = false;
      renderContextUsage();
      requestContextUsage();
      showToast("上下文压缩完成");
      return;
    }

    // 电脑端或其他设备在当前会话发送了用户消息 -> 实时同步上屏
    if (t === "session_user_message" && msg.message) {
      const cmid = msg.clientMessageId || msg.message.clientMessageId || "";
      if (cmid && state.messages.some((m) => m.clientMessageId === cmid || m.id === cmid)) {
        return;
      }
      const userText = msg.message.displayText || msg.message.text || extractMessageText(msg.message);
      if (userText) {
        state.messages.push({
          id: msg.message.id || cmid || uuid(),
          clientMessageId: cmid || null,
          role: "user",
          text: userText,
          images: extractUserImages(msg.message),
        });
        state.streamMsgId = null;
        state.streamDom = null;
        state.autoFollowBottom = true;
        renderMessages(true);
      }
      return;
    }

    // 流式分片事件（全部走序列号去重 + 局部 DOM 增量更新）
    if (t === "text_delta") {
      if (!acceptStreamEvent(msg)) return;
      setStreaming(true);
      const target = ensureStreamMessage();
      target.inThinking = false;
      target.text += msg.delta || "";
      scheduleStreamPatch();
    } else if (t === "thinking_start") {
      if (!acceptStreamEvent(msg)) return;
      setStreaming(true);
      const target = ensureStreamMessage();
      target.inThinking = true;
      if (target.thinking) target.thinking += "\n\n";
      scheduleStreamPatch();
    } else if (t === "thinking_delta") {
      if (!acceptStreamEvent(msg)) return;
      setStreaming(true);
      const target = ensureStreamMessage();
      target.inThinking = true;
      target.thinking += msg.delta || "";
      scheduleStreamPatch();
    } else if (t === "thinking_end") {
      if (!acceptStreamEvent(msg)) return;
      const target = ensureStreamMessage();
      target.inThinking = false;
      scheduleStreamPatch();
    } else if (t === "tool_start") {
      if (!acceptStreamEvent(msg)) return;
      setStreaming(true);
      const target = ensureStreamMessage();
      target.inThinking = false;
      const tid = msg.toolCallId || msg.id || uuid();
      if (!target.tools.some((x) => x.id === tid)) {
        target.tools.push({
          id: tid,
          name: msg.name || "工具",
          summary: msg.summary || msg.name || "工具",
          done: false,
          success: false,
        });
      }
      scheduleStreamPatch();
    } else if (t === "tool_end") {
      if (!acceptStreamEvent(msg)) return;
      const target = ensureStreamMessage();
      const tid = msg.toolCallId || msg.id;
      const hit = [...target.tools].reverse().find((x) => (!tid && !x.done) || x.id === tid || x.name === msg.name);
      if (hit) {
        hit.done = true;
        hit.success = !!msg.success;
        if (msg.error) hit.error = msg.error;
      }
      scheduleStreamPatch();
    } else if (t === "content_block" && msg.block) {
      if (!acceptStreamEvent(msg)) return;
      const item = normalizeMediaBlock(msg.block);
      if (item) {
        const target = ensureStreamMessage();
        if (!Array.isArray(target.media)) target.media = [];
        upsertMediaItem(target.media, item);
        scheduleStreamPatch();
      }
    } else if (
      t === "stream_turn_end" ||
      t === "agent_end" ||
      t === "turn_end" ||
      t === "stream_end" ||
      t === "abort_result"
    ) {
      if (typeof msg.streamId === "string" && msg.streamId.trim()) {
        state.streamId = msg.streamId.trim();
      }
      if (Number.isFinite(msg.seq) && msg.seq > state.lastSeq) {
        state.lastSeq = msg.seq;
      }
      // abort_result 强制核对一次落盘，正常 stream_turn_end 若全程无断线则零额外流量直接收尾
      finishStreamingTurn(t === "abort_result");
    } else if (t === "status") {
      if (typeof msg.streamId === "string" && msg.streamId.trim()) {
        if (state.streamId && state.streamId !== msg.streamId.trim()) {
          state.lastSeq = 0;
        }
        state.streamId = msg.streamId.trim();
      }
      if (msg.isStreaming === true || msg.status === "streaming") {
        state.lastStreamEventAt = Date.now();
        setStreaming(true);
      } else if (msg.isStreaming === false || msg.status === "idle") {
        finishStreamingTurn(false);
      }
    } else if (t === "error") {
      finishStreamingTurn(false);
      showToast(msg.message || "请求发生错误");
    }
  }

  // ── 审批处理 ──
  function showApproval(decision) {
    const id = decision.id || decision.confirmId;
    if (!id) return;
    const kind = decision.kind || "node_operation_approval";
    const title = decision.title || decision.toolName || decision.summary || "助手请求执行操作";
    const detail = decision.description || decision.command || decision.detail || JSON.stringify(decision.payload || "").slice(0, 260);
    state.pendingApproval = { id, kind, title, detail, raw: decision };
    els.approvalTitle.textContent = title;
    els.approvalDetail.textContent = detail;
    els.approvalBar.hidden = false;
  }

  function hideApproval() {
    state.pendingApproval = null;
    els.approvalBar.hidden = true;
  }

  async function resolveApproval(allow) {
    const cur = state.pendingApproval;
    if (!cur) return;
    els.btnApprovalAllow.disabled = true;
    els.btnApprovalDeny.disabled = true;
    try {
      const isNodeOp = cur.kind === "node_operation_approval";
      const url = isNodeOp
        ? `/api/node-operation-approvals/${encodeURIComponent(cur.id)}`
        : `/api/pending-decisions/${encodeURIComponent(cur.kind)}/${encodeURIComponent(cur.id)}/answer`;
      const body = isNodeOp
        ? { action: allow ? "confirmed" : "rejected", value: cur.raw?.approval ? { approval: cur.raw.approval } : undefined }
        : { optionId: allow ? "approve" : "deny", surface: "session" };
      await apiJson(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      showToast(allow ? "已允许执行" : "已拒绝操作");
      hideApproval();
    } catch (err) {
      showToast(`审批提交失败：${err.message}`);
    } finally {
      els.btnApprovalAllow.disabled = false;
      els.btnApprovalDeny.disabled = false;
    }
  }

  // ── 本地 Canvas 智能压缩图片（把 5MB 照片压到 ~120KB，弱网 1 秒发出） ──
  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("图片解码失败"));
        img.onload = () => {
          const maxSide = 1280;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > maxSide || h > maxSide) {
            const ratio = Math.min(maxSide / w, maxSide / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
          const base64 = dataUrl.split(",")[1] || "";
          const sizeKb = Math.max(1, Math.round((base64.length * 0.75) / 1024));
          resolve({
            id: uuid(),
            data: base64,
            mimeType: "image/jpeg",
            previewUrl: dataUrl,
            sizeKb,
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function readDocFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      if (file.size > 12 * 1024 * 1024) {
        reject(new Error(`「${file.name}」超过 12 MB 上限`));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(`读取文件「${file.name}」失败`));
      reader.onload = () => {
        const res = String(reader.result || "");
        const b64 = res.includes(",") ? res.split(",")[1] : res;
        const ext = (file.name.split(".").pop() || "FILE").slice(0, 4).toUpperCase();
        resolve({
          id: uuid(),
          name: file.name || "附件",
          mimeType: file.type || "application/octet-stream",
          dataBase64: b64,
          sizeKb: Math.max(1, Math.round(file.size / 1024)),
          ext,
        });
      };
      reader.readAsDataURL(file);
    });
  }

  function renderPendingImages() {
    els.imgStrip.innerHTML = "";
    els.imgStrip.hidden = state.pendingImages.length === 0 && state.pendingFiles.length === 0;
    for (const im of state.pendingImages) {
      const chip = document.createElement("div");
      chip.className = "img-chip";
      const preview = document.createElement("img");
      preview.src = im.previewUrl;
      preview.alt = "待发图片";
      const info = document.createElement("span");
      info.textContent = `${im.sizeKb} KB`;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        state.pendingImages = state.pendingImages.filter((x) => x.id !== im.id);
        renderPendingImages();
      });
      chip.appendChild(preview);
      chip.appendChild(info);
      chip.appendChild(rm);
      els.imgStrip.appendChild(chip);
    }
    for (const f of state.pendingFiles) {
      const chip = document.createElement("div");
      chip.className = "img-chip";
      const icon = document.createElement("span");
      icon.className = "file-chip-icon";
      icon.textContent = f.ext || "DOC";
      const nm = document.createElement("span");
      nm.className = "file-chip-name";
      nm.textContent = f.name;
      nm.title = `${f.name} (${f.sizeKb} KB)`;
      const info = document.createElement("span");
      info.textContent = f.sizeKb >= 1024 ? `${(f.sizeKb / 1024).toFixed(1)} MB` : `${f.sizeKb} KB`;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        state.pendingFiles = state.pendingFiles.filter((x) => x.id !== f.id);
        renderPendingImages();
      });
      chip.appendChild(icon);
      chip.appendChild(nm);
      chip.appendChild(info);
      chip.appendChild(rm);
      els.imgStrip.appendChild(chip);
    }
  }

  // ── 发送消息（会话 / 群聊频道，支持图片压缩 + 文档附件上传） ──
  async function sendMessage(overrideText = null, feedContext = null) {
    const text = (overrideText != null ? overrideText : els.inputMsg.value).trim();
    const images = state.pendingImages.slice();
    const files = state.pendingFiles.slice();
    if (!text && images.length === 0 && files.length === 0) return;

    if (state.mode === "channel" && state.currentChannel) {
      if (!text) return;
      els.inputMsg.value = "";
      clearDraft();
      autoResizeInput();
      const optimisticId = `ch_local_${uuid()}`;
      const optimistic = { id: optimisticId, sourceEntryId: null, role: "user", sender: "", text };
      state.messages.push(optimistic);
      renderMessages(true);
      try {
        const posted = await apiJson(`/api/channels/${encodeURIComponent(state.currentChannel.id)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, body: text }),
        });
        if (posted?.id) optimistic.sourceEntryId = posted.id;
        if (Array.isArray(posted?.entries) && posted.entries[0]?.id) {
          optimistic.id = posted.entries[0].id;
          optimistic.sourceEntryId = posted.entries[0].sourceEntryId || posted.id || optimistic.sourceEntryId;
        }
      } catch (err) {
        showToast(`频道发送失败：${err.message}`);
      }
      return;
    }

    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      showToast("实时连接尚未就绪，正在重连…");
      connectWs();
      return;
    }

    if (overrideText == null) {
      els.inputMsg.value = "";
      clearDraft();
      autoResizeInput();
    }
    state.pendingImages = [];
    state.pendingFiles = [];
    renderPendingImages();

    const defaultLabel = files.length > 0
      ? `[附件：${files.map((x) => x.name).join("、")}]`
      : "[图片]";

    // 若尚未建立会话，先调用 /api/sessions/new-detached 创建新会话
    if (!state.currentSession) {
      try {
        const agentId = state.activeAgentId || state.agents[0]?.id || "hanako";
        const cwd = els.selectCwd.value || state.activeCwd || state.bootstrap?.homeFolder || "";
        const created = await apiJson("/api/sessions/new-detached", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agentId,
            firstMessage: text || defaultLabel,
            ...(cwd ? { cwd } : {}),
            memoryEnabled: isAgentMemoryMasterEnabled(agentId) ? !!state.memoryEnabled : false,
            namespace: "home",
            recordWorkspaceHistory: true,
          }),
        });
        if (!created?.sessionId || !created?.path) {
          throw new Error("创建会话返回异常");
        }
        state.currentSession = {
          sessionId: created.sessionId,
          path: created.path,
          title: (text || defaultLabel).slice(0, 28) || "新对话",
          agentId,
          cwd: created.cwd || cwd,
        };
        updateHeader();
        void loadSessions();
      } catch (err) {
        showToast(`创建会话失败：${err.message}`);
        return;
      }
    }

    // 若有文档/代码附件，先通过网关私有安全接口上传至电脑端并拿到真实路径
    const uploadedRefs = [];
    if (files.length > 0) {
      showToast(`正在上传 ${files.length} 个附件…`);
      for (const f of files) {
        try {
          const up = await apiJson("/_lan/upload-file", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: f.name,
              mimeType: f.mimeType,
              dataBase64: f.dataBase64,
              sessionPath: state.currentSession.path,
            }),
          });
          if (up?.destPath) {
            uploadedRefs.push({ name: up.name || f.name, destPath: up.destPath });
          }
        } catch (err) {
          showToast(`附件「${f.name}」上传失败：${err.message}`);
          return;
        }
      }
    }

    const displayText = uploadedRefs.length > 0
      ? `${text ? `${text}\n` : ""}${uploadedRefs.map((u) => `📎 ${u.name}`).join("  ")}`
      : (text || "[图片]");

    const promptText = uploadedRefs.length > 0
      ? `${text || "请查看并分析我上传的附件："}\n\n${uploadedRefs.map((u) => `[用户上传附件: ${u.name}，本机路径: ${u.destPath}]`).join("\n")}`
      : (text || "请查看这张图片");

    const clientMessageId = `lite-${uuid()}`;
    state.messages.push({
      id: clientMessageId,
      clientMessageId,
      role: "user",
      text: displayText,
      images,
    });
    state.streamMsgId = null;
    state.streamDom = null;
    state.receivedStreamChunkInTurn = false;
    state.streamDirty = false;
    state.lastPromptSentAt = Date.now();
    state.lastStreamEventAt = Date.now();
    state.autoFollowBottom = true;
    ensureStreamMessage();
    setStreaming(true);
    renderMessages(true);

    const payload = {
      type: "prompt",
      clientMessageId,
      text: promptText,
      sessionId: state.currentSession.sessionId,
      sessionPath: state.currentSession.path,
      displayMessage: { text: displayText },
    };
    if (images.length > 0) {
      payload.images = images.map((im) => ({ type: "image", data: im.data, mimeType: im.mimeType }));
    }
    if (feedContext?.itemId) {
      payload.feedItemId = feedContext.itemId;
      payload.feedRevision = feedContext.revision || 1;
      payload.clientKind = "mobile";
    }

    try {
      state.ws.send(JSON.stringify(payload));
    } catch (err) {
      if (state.streamMsgId) {
        state.messages = state.messages.filter((m) => m.id !== state.streamMsgId);
      }
      state.streamMsgId = null;
      state.streamDom = null;
      setStreaming(false);
      renderMessages(true);
      // 弱网发送失败时自动把刚输入的文字放回输入框，方便用户一键重发不丢字
      if (overrideText == null && text && !els.inputMsg.value.trim()) {
        els.inputMsg.value = text;
        autoResizeInput();
        scheduleSaveDraft();
      }
      showToast(`发送失败：${err.message}`);
    }
  }

  async function retryLastTurn() {
    if (state.streaming || state.mode !== "chat") return;
    const lastUser = [...state.messages].reverse().find((m) => m.role === "user" && stripInternalTags(m.text || ""));
    if (!lastUser) {
      showToast("当前没有可重试的消息");
      return;
    }
    showToast("正在重新发送上一条消息…");
    await sendMessage(lastUser.text);
  }

  function stopStreaming() {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN || !state.currentSession) {
      finishStreamingTurn(true);
      return;
    }
    try {
      state.ws.send(JSON.stringify({
        type: "abort",
        sessionId: state.currentSession.sessionId,
        sessionPath: state.currentSession.path,
      }));
    } catch { /* ignore */ }
    finishStreamingTurn(true);
  }

  // ── 数据加载（按需轻量化） ──
  async function loadSessions() {
    try {
      const data = await apiJson("/api/sessions");
      const list = Array.isArray(data) ? data : (Array.isArray(data?.sessions) ? data.sessions : []);
      state.sessions = list.slice(0, 40);
      renderSessionList();
    } catch { /* ignore */ }
  }

  async function loadChannels() {
    try {
      const data = await apiJson("/api/channels");
      state.channels = Array.isArray(data?.channels) ? data.channels : (Array.isArray(data) ? data : []);
      renderChannelList();
    } catch { /* ignore */ }
  }

  const THINKING_LABELS = {
    off: "思考 · 关",
    none: "思考 · 关",
    minimal: "思考 · 极低",
    low: "思考 · 低",
    medium: "思考 · 中",
    high: "思考 · 高",
    max: "思考 · 极高",
    xhigh: "思考 · 极高",
    auto: "思考 · 自动",
  };

  function renderThinkingOptions(levels, currentLevel) {
    const list = Array.isArray(levels) && levels.length > 0
      ? levels
      : ["off", "low", "medium", "high", "max"];
    els.selectThinking.innerHTML = "";
    for (const lv of list) {
      const opt = document.createElement("option");
      opt.value = lv;
      opt.textContent = THINKING_LABELS[lv] || `思考 · ${lv}`;
      els.selectThinking.appendChild(opt);
    }
    const target = currentLevel && list.includes(currentLevel) ? currentLevel : (list.includes(state.thinkingLevel) ? state.thinkingLevel : list[0]);
    if (target) {
      els.selectThinking.value = target;
      state.thinkingLevel = target;
    }
  }

  async function loadThinkingLevel(sessionPath = "") {
    try {
      const qs = sessionPath
        ? `?sessionPath=${encodeURIComponent(sessionPath)}`
        : `?newSession=1&agentId=${encodeURIComponent(state.activeAgentId || "hanako")}`;
      const data = await apiJson(`/api/session-thinking-level${qs}`);
      if (typeof data?.thinkingLevel === "string" && data.thinkingLevel) {
        state.thinkingLevel = data.thinkingLevel;
      }
    } catch { /* ignore */ }
    const [prov, mid] = String(els.selectModel.value || "").split("::");
    const activeModel = state.models.find((m) => m.id === mid && (!prov || m.provider === prov));
    renderThinkingOptions(activeModel?.thinkingLevels, state.thinkingLevel);
  }

  async function loadModels(sessionPath = "") {
    try {
      const qs = sessionPath ? `?sessionPath=${encodeURIComponent(sessionPath)}` : "";
      const data = await apiJson(`/api/models${qs}`);
      const list = Array.isArray(data?.models) ? data.models : [];
      state.models = list;
      els.selectModel.innerHTML = "";
      if (!list.length) {
        els.selectModel.hidden = true;
        return;
      }
      els.selectModel.hidden = false;
      const curId = data?.current?.id || data?.activeModel?.id || list.find((m) => m.isCurrent)?.id || "";
      const curProv = data?.current?.provider || data?.activeModel?.provider || list.find((m) => m.isCurrent)?.provider || "";
      let activeModel = null;
      for (const m of list) {
        const opt = document.createElement("option");
        opt.value = `${m.provider || ""}::${m.id}`;
        opt.textContent = m.name || m.id;
        if (m.id === curId && (!curProv || m.provider === curProv)) {
          opt.selected = true;
          activeModel = m;
        }
        els.selectModel.appendChild(opt);
      }
      renderThinkingOptions(activeModel?.thinkingLevels, state.thinkingLevel || activeModel?.defaultThinkingLevel);
    } catch {
      els.selectModel.hidden = true;
    }
  }

  async function loadBootstrap() {
    try {
      const [boot, agentsRes, permRes] = await Promise.all([
        apiJson("/api/mobile/bootstrap").catch(() => ({})),
        apiJson("/api/agents").catch(() => ({ agents: [] })),
        apiJson("/api/preferences/session-permission-default").catch(() => ({ permissionMode: "default" })),
      ]);
      state.bootstrap = boot || {};
      const agents = Array.isArray(agentsRes?.agents) ? agentsRes.agents : (Array.isArray(boot?.agents) ? boot.agents : []);
      state.agents = agents;
      state.activeAgentId = boot?.currentAgentId || agents[0]?.id || "hanako";
      state.activeCwd = boot?.homeFolder || (Array.isArray(boot?.cwdHistory) ? boot.cwdHistory[0] : "") || "";
      if (typeof boot?.thinkingLevel === "string" && boot.thinkingLevel) {
        state.thinkingLevel = boot.thinkingLevel;
      }
      if (typeof boot?.memoryMasterEnabled === "boolean") {
        state.memoryMasterEnabled = boot.memoryMasterEnabled;
      }
      if (savedMemoryPref === null && typeof boot?.memoryEnabled === "boolean") {
        state.memoryEnabled = boot.memoryEnabled;
      }
      renderMemoryToggle();

      els.selectAgent.innerHTML = "";
      for (const a of agents) {
        const opt = document.createElement("option");
        opt.value = a.id;
        opt.textContent = a.name || a.id;
        if (a.id === state.activeAgentId) opt.selected = true;
        els.selectAgent.appendChild(opt);
      }

      els.selectCwd.innerHTML = "";
      const cwds = Array.from(new Set([boot?.homeFolder, ...(boot?.cwdHistory || [])].filter(Boolean)));
      if (cwds.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "默认目录";
        els.selectCwd.appendChild(opt);
      } else {
        for (const c of cwds) {
          const opt = document.createElement("option");
          opt.value = c;
          const shortName = c.split(/[\\/]/).filter(Boolean).pop() || c;
          opt.textContent = shortName;
          opt.title = c;
          if (c === state.activeCwd) opt.selected = true;
          els.selectCwd.appendChild(opt);
        }
      }
      if (permRes?.permissionMode) {
        els.selectPerm.value = permRes.permissionMode === "operate" ? "operate" : "default";
      }
      renderThinkingOptions(null, state.thinkingLevel);
      updateHeader();
    } catch (err) {
      showToast(`初始化失败：${err.message}`);
    }
  }

  // ── 纯文字版自带「日报」（零大图、仅 ~1.5KB JSON/篇） ──
  let feedArmTimer = null;

  function disarmFeedActions() {
    clearTimeout(feedArmTimer);
    feedArmTimer = null;
    state.feedArmedAction = null;
    els.btnFeedFav.classList.remove("is-armed");
    els.btnFeedHide.classList.remove("is-armed");
    const cur = state.feedItems[state.feedIdx];
    els.btnFeedFav.title = cur?.favorite ? "取消收藏" : "收藏";
    els.btnFeedFav.setAttribute("aria-label", els.btnFeedFav.title);
    els.btnFeedHide.title = "隐藏";
    els.btnFeedHide.setAttribute("aria-label", "隐藏");
  }

  function armFeedAction(kind) {
    disarmFeedActions();
    state.feedArmedAction = kind;
    const cur = state.feedItems[state.feedIdx];
    if (kind === "fav") {
      els.btnFeedFav.classList.add("is-armed");
      const label = cur?.favorite ? "再点一次取消收藏" : "再点一次确认收藏";
      els.btnFeedFav.title = label;
      els.btnFeedFav.setAttribute("aria-label", label);
      showToast(label);
    } else if (kind === "hide") {
      els.btnFeedHide.classList.add("is-armed");
      els.btnFeedHide.title = "再点一次确认隐藏";
      els.btnFeedHide.setAttribute("aria-label", "再点一次确认隐藏");
      showToast("再点一次确认隐藏");
    }
    feedArmTimer = setTimeout(() => { disarmFeedActions(); }, 3500);
  }

  function syncFeedHeaderActions(hasItem, item = null) {
    els.btnFeedFav.hidden = !hasItem;
    els.btnFeedHide.hidden = !hasItem;
    if (els.feedHeadSep) els.feedHeadSep.hidden = !hasItem;
    const isFav = !!(hasItem && item?.favorite);
    els.btnFeedFav.classList.toggle("is-fav", isFav);
    els.btnFeedFav.setAttribute("aria-pressed", String(isFav));
    if (state.feedArmedAction !== "fav") {
      els.btnFeedFav.title = isFav ? "取消收藏" : "收藏";
      els.btnFeedFav.setAttribute("aria-label", els.btnFeedFav.title);
    }
  }

  async function loadFeedSlate(silent = false) {
    try {
      const data = await apiJson("/api/feed/slate?clientKind=mobile");
      state.feedItems = Array.isArray(data?.items) ? data.items : [];
      state.feedLoaded = true;
      const hasUnread = state.feedItems.some((x) => x.unread !== false);
      els.feedBadge.hidden = !hasUnread;
      if (!silent) {
        if (state.feedIdx >= state.feedItems.length) state.feedIdx = 0;
        await renderCurrentFeedArticle();
      }
    } catch (err) {
      if (!silent) {
        disarmFeedActions();
        syncFeedHeaderActions(false);
        els.feedBody.innerHTML = `<div class="feed-loading">日报加载失败：${escHtml(err.message)}</div>`;
        els.feedFoot.hidden = true;
      }
    }
  }

  async function renderCurrentFeedArticle() {
    disarmFeedActions();
    if (!state.feedItems.length) {
      els.feedCounter.textContent = "";
      els.feedBody.innerHTML = '<div class="feed-loading">今日暂无新的自带日报内容</div>';
      els.feedFoot.hidden = true;
      syncFeedHeaderActions(false);
      return;
    }
    const item = state.feedItems[state.feedIdx];
    els.feedCounter.textContent = `${state.feedIdx + 1} / ${state.feedItems.length}`;
    els.feedFoot.hidden = false;
    els.btnFeedPrev.disabled = state.feedIdx <= 0;
    els.btnFeedNext.disabled = state.feedIdx >= state.feedItems.length - 1;
    syncFeedHeaderActions(true, item);

    let article = state.feedCache.get(item.itemId);
    if (!article) {
      els.feedBody.innerHTML = '<div class="feed-loading">正在提取纯文字日报…</div>';
      try {
        article = await apiJson(`/_lan/feed-lite/${encodeURIComponent(item.itemId)}`);
        state.feedCache.set(item.itemId, article);
      } catch (err) {
        els.feedBody.innerHTML = `<div class="feed-loading">正文加载失败：${escHtml(err.message)}</div>`;
        return;
      }
    }

    const parts = [];
    const eyebrow = article.eyebrow || (item.source?.displayName ? `${item.source.displayName} · 每日日报` : "每日日报");
    parts.push(`<div class="feed-eyebrow">${escHtml(eyebrow)}</div>`);
    parts.push(`<h2 class="feed-title">${escHtml(article.title || item.title || "每日日报")}</h2>`);
    if (article.line) {
      parts.push(`<div class="feed-lead">${escHtml(article.line)}</div>`);
    }
    for (const p of article.body || []) {
      parts.push(`<p class="feed-para">${escHtml(p)}</p>`);
    }
    if (Array.isArray(article.facts) && article.facts.length > 0) {
      parts.push('<div class="feed-facts">' + article.facts.map((f) => (
        `<div><div class="feed-fact-k">${escHtml(f.k)}</div><div class="feed-fact-v">${escHtml(f.v)}</div></div>`
      )).join("") + "</div>");
    }
    if (article.sourceNote) {
      parts.push(`<div class="feed-source">${escHtml(article.sourceNote)}</div>`);
    }
    const asks = Array.isArray(article.asks) && article.asks.length > 0
      ? article.asks
      : (item.ask ? [item.ask] : []);
    if (asks.length > 0) {
      parts.push('<div class="feed-asks">' + asks.map((q) => (
        `<button type="button" class="feed-ask-chip" data-feed-ask="${escHtml(q)}">${escHtml(q)}</button>`
      )).join("") + "</div>");
    }
    els.feedBody.innerHTML = parts.join("");
    els.feedBody.scrollTop = 0;
  }

  function startFeedDiscussion(promptText) {
    const item = state.feedItems[state.feedIdx];
    const article = item ? state.feedCache.get(item.itemId) : null;
    els.feedSheet.hidden = true;
    startNewChat();
    const title = article?.title || item?.title || "这篇日报";
    const finalPrompt = promptText
      ? `关于日报《${title}》：${promptText}`
      : `我想和你聊聊今天这篇日报《${title}》`;
    void sendMessage(finalPrompt, item ? { itemId: item.itemId, revision: item.revision } : null);
  }

  // ── 输入框自适应高度 + 本地草稿自动防丢（防手机切后台被回收丢字） ──
  const DRAFT_STORAGE_KEY = "hana_lite_draft";
  let draftSaveTimer = null;

  function scheduleSaveDraft() {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = setTimeout(() => {
      try {
        const val = els.inputMsg.value || "";
        if (val.trim()) localStorage.setItem(DRAFT_STORAGE_KEY, val);
        else localStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch { /* ignore */ }
    }, 220);
  }

  function clearDraft() {
    clearTimeout(draftSaveTimer);
    try { localStorage.removeItem(DRAFT_STORAGE_KEY); } catch { /* ignore */ }
  }

  function autoResizeInput() {
    els.inputMsg.style.height = "auto";
    els.inputMsg.style.height = Math.min(120, Math.max(36, els.inputMsg.scrollHeight)) + "px";
  }

  try {
    const savedDraft = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (savedDraft) {
      els.inputMsg.value = savedDraft;
      autoResizeInput();
    }
  } catch { /* ignore */ }

  // ── 事件绑定 ──
  els.btnDrawer.addEventListener("click", () => {
    setDrawerOpen(true);
    void loadSessions();
    void loadChannels();
  });
  els.btnDrawerClose.addEventListener("click", () => setDrawerOpen(false));
  els.drawerBackdrop.addEventListener("click", () => setDrawerOpen(false));
  els.btnNewTop.addEventListener("click", startNewChat);
  els.btnNewChat.addEventListener("click", () => { setDrawerOpen(false); startNewChat(); });
  els.btnOpenHistoryWelcome.addEventListener("click", () => { setDrawerOpen(true); void loadSessions(); });

  els.dtabSessions.addEventListener("click", () => {
    els.dtabSessions.classList.add("active");
    els.dtabChannels.classList.remove("active");
    els.sessionList.hidden = false;
    els.channelList.hidden = true;
    if (els.sessionSearchWrap) els.sessionSearchWrap.hidden = false;
  });
  els.dtabChannels.addEventListener("click", () => {
    els.dtabChannels.classList.add("active");
    els.dtabSessions.classList.remove("active");
    els.channelList.hidden = false;
    els.sessionList.hidden = true;
    if (els.sessionSearchWrap) els.sessionSearchWrap.hidden = true;
    void loadChannels();
  });

  if (els.inputSessionSearch) {
    els.inputSessionSearch.addEventListener("input", () => {
      state.sessionQuery = els.inputSessionSearch.value || "";
      closeSessionMenu();
      renderSessionList();
    });
  }
  if (els.sessionList) {
    els.sessionList.addEventListener("scroll", () => {
      if (els.sessionMenu && !els.sessionMenu.hidden) closeSessionMenu();
    }, { passive: true });
  }
  if (els.channelList) {
    els.channelList.addEventListener("scroll", () => {
      if (els.sessionMenu && !els.sessionMenu.hidden) closeSessionMenu();
    }, { passive: true });
  }
  if (els.btnSummaryClose) {
    els.btnSummaryClose.addEventListener("click", closeSummarySheet);
  }
  if (els.summarySheet) {
    els.summarySheet.addEventListener("click", (ev) => {
      if (ev.target === els.summarySheet) closeSummarySheet();
    });
  }
  document.addEventListener("click", (ev) => {
    if (!els.sessionMenu || els.sessionMenu.hidden) return;
    const t = ev.target;
    if (t instanceof Element && !els.sessionMenu.contains(t) && !t.closest?.(".list-more-btn")) {
      closeSessionMenu();
    }
  });

  if (els.btnMemoryToggle) {
    els.btnMemoryToggle.addEventListener("click", () => {
      if (!isAgentMemoryMasterEnabled(state.activeAgentId)) {
        showToast("当前助手已在电脑端关闭总记忆开关");
        return;
      }
      state.memoryEnabled = !state.memoryEnabled;
      savedMemoryPref = state.memoryEnabled;
      try { localStorage.setItem(MEMORY_PREF_KEY, state.memoryEnabled ? "1" : "0"); } catch { /* ignore */ }
      renderMemoryToggle();
      showToast(state.memoryEnabled ? "新建对话将开启记忆" : "新建对话将关闭记忆（不写入记忆）");
    });
  }

  els.btnTheme.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-lite-theme");
    const isDark = cur ? cur === "dark" : detectInitialIsDark();
    const next = isDark ? "light" : "dark";
    applyLiteTheme(next, true);
    showToast(next === "dark" ? "已切换深色（青夜）" : "已切换浅色（暖纸）");
  });

  els.selectAgent.addEventListener("change", () => {
    state.activeAgentId = els.selectAgent.value;
    renderMemoryToggle();
    updateHeader();
    void loadThinkingLevel(state.currentSession?.path || "");
  });
  els.selectCwd.addEventListener("change", () => {
    state.activeCwd = els.selectCwd.value;
  });

  if (els.selectFontFamily) {
    els.selectFontFamily.addEventListener("change", () => {
      applyTypography(els.selectFontFamily.value, els.selectFontSize?.value || "md", true);
    });
  }
  if (els.selectFontSize) {
    els.selectFontSize.addEventListener("change", () => {
      applyTypography(els.selectFontFamily?.value || "sans", els.selectFontSize.value, true);
    });
  }
  if (els.imgLightboxDownload) {
    els.imgLightboxDownload.addEventListener("click", () => {
      void saveOriginalImage(lightboxCurrent.url, lightboxCurrent.name, els.imgLightboxDownload);
    });
  }
  if (els.btnLightboxClose) {
    els.btnLightboxClose.addEventListener("click", closeLightbox);
  }
  if (els.imgLightboxStage) {
    els.imgLightboxStage.addEventListener("click", (ev) => {
      if (ev.target === els.imgLightboxStage) closeLightbox();
    });
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (els.imgLightbox && !els.imgLightbox.hidden) closeLightbox();
      if (els.summarySheet && !els.summarySheet.hidden) closeSummarySheet();
      if (els.sessionMenu && !els.sessionMenu.hidden) closeSessionMenu();
    }
  });

  els.selectModel.addEventListener("change", async () => {
    const [provider, modelId] = String(els.selectModel.value || "").split("::");
    if (!modelId) return;
    const hit = state.models.find((m) => m.id === modelId && (!provider || m.provider === provider));
    if (hit) renderThinkingOptions(hit.thinkingLevels, state.thinkingLevel || hit.defaultThinkingLevel);
    if (!state.currentSession?.path) {
      showToast("发送首条消息后将使用所选模型");
      return;
    }
    try {
      await apiJson("/api/models/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionPath: state.currentSession.path, modelId, provider }),
      });
      showToast(`已切换模型：${modelId}`);
      void loadThinkingLevel(state.currentSession.path);
      setTimeout(() => requestContextUsage(), 250);
    } catch (err) {
      showToast(`切换模型失败：${err.message}`);
    }
  });

  els.selectThinking.addEventListener("change", async () => {
    const level = els.selectThinking.value;
    state.thinkingLevel = level;
    if (!state.currentSession?.path) {
      showToast(`已设定思考强度：${THINKING_LABELS[level] || level}`);
      return;
    }
    try {
      await apiJson("/api/session-thinking-level", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionPath: state.currentSession.path, level }),
      });
      showToast(`已调整为 ${THINKING_LABELS[level] || level}`);
    } catch (err) {
      showToast(`调整思考强度失败：${err.message}`);
    }
  });

  els.selectPerm.addEventListener("change", async () => {
    const mode = els.selectPerm.value;
    try {
      await apiJson("/api/session-permission-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          currentSessionOnly: !!state.currentSession?.sessionId,
          ...(state.currentSession?.sessionId ? { sessionId: state.currentSession.sessionId } : {}),
        }),
      });
      showToast(mode === "operate" ? "已切换为自动执行模式" : "已切换为操作前询问确认");
    } catch (err) {
      showToast(`切换权限失败：${err.message}`);
    }
  });

  els.btnPickImg.addEventListener("click", () => els.fileImage.click());
  els.fileImage.addEventListener("change", async () => {
    const files = Array.from(els.fileImage.files || []).slice(0, 4);
    els.fileImage.value = "";
    for (const f of files) {
      try {
        if (f.type && f.type.startsWith("image/")) {
          if (state.pendingImages.length >= 4) {
            showToast("单次最多添加 4 张图片");
            continue;
          }
          const compressed = await compressImageFile(f);
          state.pendingImages.push(compressed);
        } else {
          if (state.pendingFiles.length >= 4) {
            showToast("单次最多添加 4 个文档附件");
            continue;
          }
          const doc = await readDocFileAsBase64(f);
          state.pendingFiles.push(doc);
        }
      } catch (err) {
        showToast(err.message || "附件处理失败");
      }
    }
    renderPendingImages();
  });

  els.inputMsg.addEventListener("input", () => {
    autoResizeInput();
    scheduleSaveDraft();
  });
  if (els.btnScrollBottom) {
    els.btnScrollBottom.addEventListener("click", () => {
      state.autoFollowBottom = true;
      if (typeof els.chatScroll.scrollTo === "function") {
        els.chatScroll.scrollTo({ top: els.chatScroll.scrollHeight, behavior: "smooth" });
      } else {
        els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
      }
      els.btnScrollBottom.hidden = true;
    });
  }
  els.inputMsg.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && window.innerWidth > 768) {
      ev.preventDefault();
      void sendMessage();
    }
  });
  els.composerForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void sendMessage();
  });
  els.btnStop.addEventListener("click", stopStreaming);

  els.btnApprovalAllow.addEventListener("click", () => resolveApproval(true));
  els.btnApprovalDeny.addEventListener("click", () => resolveApproval(false));

  // 上下文用量浮条交互
  els.btnCtxUsage.addEventListener("click", () => {
    els.ctxPopover.hidden = !els.ctxPopover.hidden;
    if (!els.ctxPopover.hidden) requestContextUsage();
  });
  els.btnCtxCompact.addEventListener("click", () => {
    els.ctxPopover.hidden = true;
    triggerCompactContext();
  });
  els.btnCtxNew.addEventListener("click", () => {
    els.ctxPopover.hidden = true;
    startNewChat();
  });
  document.addEventListener("click", (ev) => {
    if (els.ctxPopover.hidden) return;
    const t = ev.target;
    if (t instanceof Element && !els.ctxPopover.contains(t) && !els.btnCtxUsage.contains(t)) {
      els.ctxPopover.hidden = true;
    }
  });

  // 日报弹窗交互（含左右滑切篇）
  const openFeedModal = () => {
    els.feedSheet.hidden = false;
    if (!state.feedLoaded) {
      void loadFeedSlate(false);
    } else {
      void renderCurrentFeedArticle();
    }
  };
  els.btnFeed.addEventListener("click", openFeedModal);
  els.btnOpenFeedWelcome.addEventListener("click", openFeedModal);
  els.btnFeedClose.addEventListener("click", () => { disarmFeedActions(); els.feedSheet.hidden = true; });
  els.feedSheet.addEventListener("click", (ev) => {
    if (ev.target === els.feedSheet) {
      disarmFeedActions();
      els.feedSheet.hidden = true;
      return;
    }
    if (state.feedArmedAction && ev.target instanceof Element
      && !els.btnFeedFav.contains(ev.target)
      && !els.btnFeedHide.contains(ev.target)) {
      disarmFeedActions();
    }
  });
  els.btnFeedRefresh.addEventListener("click", () => {
    disarmFeedActions();
    state.feedCache.clear();
    void loadFeedSlate(false);
  });
  els.btnFeedPrev.addEventListener("click", () => {
    if (state.feedIdx > 0) { state.feedIdx--; void renderCurrentFeedArticle(); }
  });
  els.btnFeedNext.addEventListener("click", () => {
    if (state.feedIdx < state.feedItems.length - 1) { state.feedIdx++; void renderCurrentFeedArticle(); }
  });
  els.btnFeedFav.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const item = state.feedItems[state.feedIdx];
    if (!item) return;
    if (state.feedArmedAction !== "fav") {
      armFeedAction("fav");
      return;
    }
    disarmFeedActions();
    const next = !item.favorite;
    try {
      await apiJson(`/api/feed/items/${encodeURIComponent(item.itemId)}/favorite`, {
        method: next ? "PUT" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientKind: "mobile" }),
      });
      item.favorite = next;
      syncFeedHeaderActions(true, item);
      showToast(next ? "已收藏该日报" : "已取消收藏");
    } catch (err) {
      showToast(`操作失败：${err.message}`);
    }
  });
  els.btnFeedHide.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    const item = state.feedItems[state.feedIdx];
    if (!item) return;
    if (state.feedArmedAction !== "hide") {
      armFeedAction("hide");
      return;
    }
    disarmFeedActions();
    try {
      await apiJson(`/api/feed/items/${encodeURIComponent(item.itemId)}/hide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientKind: "mobile" }),
      });
      state.feedItems.splice(state.feedIdx, 1);
      if (state.feedIdx >= state.feedItems.length) state.feedIdx = Math.max(0, state.feedItems.length - 1);
      showToast("已隐藏该条日报");
      void renderCurrentFeedArticle();
    } catch (err) {
      showToast(`隐藏失败：${err.message}`);
    }
  });
  els.btnFeedChat.addEventListener("click", () => startFeedDiscussion(""));
  els.feedBody.addEventListener("click", (ev) => {
    const chip = ev.target instanceof Element ? ev.target.closest("[data-feed-ask]") : null;
    if (chip) startFeedDiscussion(chip.getAttribute("data-feed-ask") || "");
  });

  // 日报正文支持水平左右轻滑切换上一篇 / 下一篇
  let feedSwipeX = 0, feedSwipeY = 0;
  els.feedBody.addEventListener("touchstart", (ev) => {
    if (ev.touches.length !== 1) return;
    feedSwipeX = ev.touches[0].clientX;
    feedSwipeY = ev.touches[0].clientY;
  }, { passive: true });
  els.feedBody.addEventListener("touchend", (ev) => {
    if (!ev.changedTouches.length) return;
    const dx = ev.changedTouches[0].clientX - feedSwipeX;
    const dy = ev.changedTouches[0].clientY - feedSwipeY;
    if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0 && state.feedIdx < state.feedItems.length - 1) {
        state.feedIdx++;
        void renderCurrentFeedArticle();
      } else if (dx > 0 && state.feedIdx > 0) {
        state.feedIdx--;
        void renderCurrentFeedArticle();
      }
    }
  }, { passive: true });

  // ── 移动端切回前台 / 网络恢复时自动续传与对账 ──
  let lastResumeCheckAt = 0;
  function handleAppResume() {
    const now = Date.now();
    if (now - lastResumeCheckAt < 600) return;
    lastResumeCheckAt = now;
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      state.streamDirty = true;
      state.wsReconnectDelay = 500;
      connectWs(true);
    } else if (state.mode === "chat" && state.currentSession) {
      if (state.streaming) {
        state.streamDirty = true;
        resumeCurrentStream(false);
      }
      void reconcileCurrentSession({ checkStatusFirst: true, fetchHistoryIfIdle: true });
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      handleAppResume();
    }
  });
  window.addEventListener("online", handleAppResume);
  window.addEventListener("pageshow", (ev) => {
    if (ev.persisted) handleAppResume();
  });

  // ── 启动 ──
  void loadBootstrap().then(() => {
    connectWs();
    void loadSessions();
    void loadChannels();
    void loadModels();
    void loadFeedSlate(true);
  });
})();

