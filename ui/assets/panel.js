import { hana } from "./sdk.js";
import { followHostTheme } from "./theme.js";

// 立即向宿主发送就绪握手（确保 Hanako 设置页 5 秒内正常渲染），并同步宿主主题
try { hana.ready?.(); } catch { /* ignore outside host */ }
followHostTheme();

const $ = (id) => document.getElementById(id);

const els = {
  badge: $("status-badge"),
  sub: $("status-sub"),
  alertBox: $("alert-box"),
  alertText: $("alert-text"),
  btnRetry: $("btn-retry"),
  btnDoctor: $("btn-doctor"),
  btnRefresh: $("btn-refresh"),
  doctorSection: $("doctor-section"),
  doctorBadge: $("doctor-badge"),
  doctorList: $("doctor-list"),
  btnDoctorClose: $("btn-doctor-close"),
  pendingSection: $("pending-section"),
  pendingList: $("pending-list"),
  toggleLan: $("toggle-lan"),
  toggleAutoStart: $("toggle-autostart"),
  inputPort: $("input-port"),
  selectIp: $("select-ip"),
  hanaMeta: $("hana-meta"),
  remoteDetectMeta: $("remote-detect-meta"),
  btnSaveNet: $("btn-save-net"),
  netTabLan: $("net-tab-lan"),
  netTabRemote: $("net-tab-remote"),
  netTabHint: $("net-tab-hint"),
  remoteConfigRow: $("remote-config-row"),
  selectRemoteIp: $("select-remote-ip"),
  inputRemoteOrigin: $("input-remote-origin"),
  btnSaveRemote: $("btn-save-remote"),
  btnClearRemote: $("btn-clear-remote"),
  remoteGuideBox: $("remote-guide-box"),
  modeLive: $("mode-live"),
  modeMobile: $("mode-mobile"),
  modeHint: $("mode-hint"),
  labelLiveUrl: $("label-live-url"),
  labelMobileUrl: $("label-mobile-url"),
  qrImg: $("qr-img"),
  qrPlaceholder: $("qr-placeholder"),
  qrCaption: $("qr-caption"),
  pairIdleBox: $("pair-idle-box"),
  pairActiveBox: $("pair-active-box"),
  btnStartPair: $("btn-start-pair"),
  pairCountdown: $("pair-countdown"),
  pairCodeVal: $("pair-code-val"),
  btnCopyPair: $("btn-copy-pair"),
  btnCancelPair: $("btn-cancel-pair"),
  inputLiveUrl: $("input-live-url"),
  inputMobileUrl: $("input-mobile-url"),
  btnCopyLive: $("btn-copy-live"),
  btnCopyMobile: $("btn-copy-mobile"),
  sessionCount: $("session-count"),
  btnKickAll: $("btn-kick-all"),
  sessionList: $("session-list"),
  keyCount: $("key-count"),
  inputKeyName: $("input-key-name"),
  btnCreateKey: $("btn-create-key"),
  newSecretBox: $("new-secret-box"),
  inputNewSecret: $("input-new-secret"),
  btnCopySecret: $("btn-copy-secret"),
  keyList: $("key-list"),
  pwdBadge: $("pwd-badge"),
  inputUsername: $("input-username"),
  inputPassword: $("input-password"),
  btnSavePwd: $("btn-save-pwd"),
  btnClearPwd: $("btn-clear-pwd"),
  auditCount: $("audit-count"),
  auditList: $("audit-list"),
  platformTip: $("platform-tip"),
  toast: $("toast"),
};

let currentState = null;
let busy = false;
let toastTimer = null;
let qrBlobUrl = null;
let qrLoadSeq = 0;
let lastQrKey = "";
let qrTarget = "live"; // "live"（新版界面） | "lite"（极简视图）
let activeChannel = "lan"; // "lan"（局域网） | "remote"（远程专网）
let countdownTimer = null;
let pollTimer = null;

function clearQrImage() {
  lastQrKey = "";
  if (qrBlobUrl) {
    URL.revokeObjectURL(qrBlobUrl);
    qrBlobUrl = null;
  }
  els.qrImg.hidden = true;
  els.qrImg.removeAttribute("src");
}

async function loadQrImage({ ip = "", port = 14500, origin = "", target = "live", pairToken = "" }) {
  const key = `${origin || `${ip}:${port}`}:${target}:${pairToken}`;
  if (key === lastQrKey && !els.qrImg.hidden) return;
  lastQrKey = key;

  const seq = ++qrLoadSeq;
  const qs = new URLSearchParams({
    target: target === "live" ? "live" : "lite",
    t: String(Date.now()),
  });
  if (origin) {
    qs.set("origin", origin);
  } else {
    qs.set("ip", ip);
    qs.set("port", String(port || 14500));
  }
  if (pairToken) qs.set("pairToken", pairToken);

  try {
    const res = await hana.api.fetch(`/qr.svg?${qs.toString()}`);
    if (seq !== qrLoadSeq) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const svgText = await res.text();
    if (seq !== qrLoadSeq) return;
    const nextUrl = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }));
    if (qrBlobUrl) URL.revokeObjectURL(qrBlobUrl);
    qrBlobUrl = nextUrl;
    els.qrImg.src = nextUrl;
    els.qrImg.hidden = false;
    els.qrPlaceholder.hidden = true;
  } catch {
    if (seq !== qrLoadSeq) return;
    clearQrImage();
    els.qrPlaceholder.hidden = false;
    els.qrPlaceholder.textContent = "二维码加载失败，请点击刷新";
  }
}

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2400);
}

async function copyText(text) {
  if (!text) return;
  try {
    if (hana?.clipboard?.writeText) {
      await hana.clipboard.writeText(text);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      throw new Error("clipboard_unavailable");
    }
    showToast("已复制到剪贴板");
  } catch {
    showToast("复制失败，请手动选中复制");
  }
}

async function apiJson(path, options = {}) {
  const res = await hana.api.fetch(path, options);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text || `HTTP ${res.status}` };
  }
  if (!res.ok && data?.error) {
    throw new Error(data.error);
  }
  return data;
}

function formatTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}

function formatPairCode(code) {
  const s = String(code || "").replace(/\D/g, "");
  return s.length === 6 ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
}

function updateModeButtons(liveAvailable, liveVersion) {
  if (!liveAvailable && qrTarget === "live") {
    qrTarget = "lite";
  }
  const isLive = qrTarget === "live";
  els.modeLive.classList.toggle("active", isLive);
  els.modeLive.setAttribute("aria-selected", String(isLive));
  els.modeLive.disabled = !liveAvailable;
  els.modeMobile.classList.toggle("active", !isLive);
  els.modeMobile.setAttribute("aria-selected", String(!isLive));

  const isRemote = activeChannel === "remote";
  els.netTabLan.classList.toggle("active", !isRemote);
  els.netTabLan.setAttribute("aria-selected", String(!isRemote));
  els.netTabRemote.classList.toggle("active", isRemote);
  els.netTabRemote.setAttribute("aria-selected", String(isRemote));
  els.remoteConfigRow.hidden = !isRemote;

  const verTag = liveVersion ? ` v${liveVersion}` : "";
  const prefix = isRemote ? "远程 · " : "局域网 · ";
  els.labelLiveUrl.textContent = liveAvailable
    ? `${prefix}新版界面（同步本机${verTag}）`
    : `${prefix}新版界面（未检测到本机新版前端）`;
  if (els.labelMobileUrl) {
    els.labelMobileUrl.textContent = `${prefix}极简视图（低带宽秒开 · 推荐远程专网使用）`;
  }

  els.modeHint.textContent = isLive
    ? "扫码进入新版界面（同步本机全部最新功能，局域网高速推荐）"
    : "扫码进入极简视图（< 25KB 秒开，支持流式对话、日报纯文字、图片压缩与审批，弱网首选）";
}

function renderPendingRequests(requests) {
  const list = Array.isArray(requests) ? requests : [];
  els.pendingSection.hidden = list.length === 0;
  els.pendingList.innerHTML = "";
  for (const r of list) {
    const row = document.createElement("div");
    row.className = "pending-item";

    const info = document.createElement("div");
    info.className = "pending-info";

    const title = document.createElement("div");
    title.className = "pending-title";
    const nameSpan = document.createElement("span");
    nameSpan.textContent = r.deviceName || "局域网设备";
    const pill = document.createElement("span");
    pill.className = "verify-pill";
    pill.textContent = r.verifyCode || "----";
    title.appendChild(nameSpan);
    title.appendChild(pill);

    const meta = document.createElement("div");
    meta.className = "key-meta";
    meta.textContent = `来源 IP：${r.ip || "未知"} · 请核对手机屏幕上的 4 位数字后放行`;

    info.appendChild(title);
    info.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "pending-actions";

    const rejectBtn = document.createElement("button");
    rejectBtn.type = "button";
    rejectBtn.className = "btn btn-danger btn-sm";
    rejectBtn.textContent = "拒绝";
    rejectBtn.addEventListener("click", () => handlePairDecision(r.id, false));

    const approveBtn = document.createElement("button");
    approveBtn.type = "button";
    approveBtn.className = "btn btn-primary btn-sm";
    approveBtn.textContent = "允许连接";
    approveBtn.addEventListener("click", () => handlePairDecision(r.id, true));

    actions.appendChild(rejectBtn);
    actions.appendChild(approveBtn);

    row.appendChild(info);
    row.appendChild(actions);
    els.pendingList.appendChild(row);
  }
}

function updatePairCountdown() {
  const pair = currentState?.gateway?.activePairCode;
  if (!pair || !pair.expiresAt) {
    clearInterval(countdownTimer);
    countdownTimer = null;
    return;
  }
  const remain = Math.max(0, Math.ceil((pair.expiresAt - Date.now()) / 1000));
  els.pairCountdown.textContent = `剩余 ${remain}s`;
  if (remain <= 0) {
    clearInterval(countdownTimer);
    countdownTimer = null;
    void refreshState(true);
  }
}

let editingSessionId = null;

function renderSessions(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  els.sessionCount.textContent = String(list.length);
  els.btnKickAll.hidden = list.length === 0;
  // 若正在行内编辑某台设备备注，避免后台轮询把输入框刷掉
  if (editingSessionId && list.some((x) => x.id === editingSessionId)) {
    const activeInput = els.sessionList.querySelector("input[data-rename-input]");
    if (activeInput && document.activeElement === activeInput) {
      return;
    }
  }
  els.sessionList.innerHTML = "";
  if (list.length === 0) {
    editingSessionId = null;
    const div = document.createElement("div");
    div.className = "empty-tip";
    div.textContent = "暂无已授权设备，使用上方「生成一次性配对」扫码即可自动授权";
    els.sessionList.appendChild(div);
    return;
  }
  for (const s of list) {
    const row = document.createElement("div");
    row.className = "key-item";

    const main = document.createElement("div");
    main.className = "key-main";

    if (editingSessionId === s.id) {
      const editRow = document.createElement("div");
      editRow.className = "device-title-row";
      editRow.style.gap = "6px";

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "input";
      inp.setAttribute("data-rename-input", s.id);
      inp.maxLength = 40;
      inp.value = s.deviceName || "";
      inp.placeholder = "输入设备备注（如：我的手机）";
      inp.style.cssText = "height:28px;font-size:12.5px;padding:0 8px;flex:1;min-width:110px;";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn btn-primary btn-sm";
      saveBtn.textContent = "保存";
      saveBtn.addEventListener("click", () => handleRenameSession(s.id, inp.value));

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn btn-secondary btn-sm";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", () => {
        editingSessionId = null;
        renderSessions(currentState?.gateway?.sessions);
      });

      inp.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          void handleRenameSession(s.id, inp.value);
        } else if (ev.key === "Escape") {
          editingSessionId = null;
          renderSessions(currentState?.gateway?.sessions);
        }
      });

      editRow.appendChild(inp);
      editRow.appendChild(saveBtn);
      editRow.appendChild(cancelBtn);
      main.appendChild(editRow);
      row.appendChild(main);
      els.sessionList.appendChild(row);
      setTimeout(() => { inp.focus(); inp.select(); }, 20);
      continue;
    }

    const titleRow = document.createElement("div");
    titleRow.className = "device-title-row";

    const dot = document.createElement("span");
    dot.className = `online-dot${s.online ? " is-online" : ""}`;
    dot.title = s.online ? "当前在线" : "离线（已记住信任）";

    const name = document.createElement("span");
    name.className = "key-name";
    name.textContent = s.deviceName || "信任设备";

    const scopeTag = document.createElement("span");
    scopeTag.className = `method-tag${s.networkScope === "remote" ? " scope-tag-remote" : ""}`;
    scopeTag.textContent = s.networkLabel || (s.networkScope === "remote" ? "远程专网" : "局域网");

    const tag = document.createElement("span");
    tag.className = "method-tag";
    tag.textContent = s.authMethodLabel || "信任设备";

    titleRow.appendChild(dot);
    titleRow.appendChild(name);
    titleRow.appendChild(scopeTag);
    titleRow.appendChild(tag);

    const meta = document.createElement("div");
    meta.className = "key-meta";
    const stateText = s.online ? "在线" : `最近活跃 ${formatTime(s.lastSeenAt || s.createdAt)}`;
    meta.textContent = `${s.ip ? `${s.ip} · ` : ""}${stateText}`;

    main.appendChild(titleRow);
    main.appendChild(meta);

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;align-items:center;gap:6px;flex-shrink:0;";

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.className = "btn btn-secondary btn-sm";
    renameBtn.textContent = "改名";
    renameBtn.addEventListener("click", () => {
      editingSessionId = s.id;
      renderSessions(currentState?.gateway?.sessions);
    });

    const kickBtn = document.createElement("button");
    kickBtn.type = "button";
    kickBtn.className = "btn btn-danger btn-sm";
    kickBtn.textContent = "踢下线";
    kickBtn.addEventListener("click", () => handleKickSession(s.id));

    actions.appendChild(renameBtn);
    actions.appendChild(kickBtn);

    row.appendChild(main);
    row.appendChild(actions);
    els.sessionList.appendChild(row);
  }
}

function renderAuditLogs(logs) {
  const list = Array.isArray(logs) ? logs : [];
  els.auditCount.textContent = String(list.length);
  els.auditList.innerHTML = "";
  if (list.length === 0) {
    const div = document.createElement("div");
    div.className = "empty-tip";
    div.textContent = "暂无安全与登录记录";
    els.auditList.appendChild(div);
    return;
  }
  for (const item of list) {
    const row = document.createElement("div");
    row.className = `audit-item${item.type === "warn" ? " audit-item-warn" : ""}`;

    const detail = document.createElement("div");
    detail.className = "audit-detail";
    const who = [item.deviceName, item.ip].filter(Boolean).join(" · ");
    detail.textContent = who ? `[${who}] ${item.detail}` : item.detail;

    const time = document.createElement("div");
    time.className = "audit-time";
    time.textContent = formatTime(item.time);

    row.appendChild(detail);
    row.appendChild(time);
    els.auditList.appendChild(row);
  }
}

function renderState(state) {
  currentState = state;
  const gw = state?.gateway || null;
  const prefs = state?.prefs || {};
  const listening = !!gw?.listening;
  const liveAvailable = !!gw?.liveRenderer?.available;
  const liveVersion = gw?.liveRenderer?.version || gw?.hanaServer?.version || "";

  // 状态徽章与副标题
  if (state?.permissionHint) {
    els.badge.textContent = "等待授权";
    els.badge.className = "badge badge-warn";
    els.sub.textContent = "需要授予本机运行与局域网网络权限";
  } else if (listening) {
    els.badge.textContent = "运行中";
    els.badge.className = "badge badge-ok";
    const wsText = gw.activeWsCount > 0 ? ` · ${gw.activeWsCount} 个实时连接` : "";
    els.sub.textContent = `正在监听 0.0.0.0:${gw.actualPort}${wsText}`;
  } else if (gw) {
    els.badge.textContent = "已关闭";
    els.badge.className = "badge badge-idle";
    els.sub.textContent = "局域网访问当前未开启，仅限本机使用";
  } else {
    els.badge.textContent = "未就绪";
    els.badge.className = "badge badge-warn";
    els.sub.textContent = "局域网网关尚未启动";
  }

  // 错误/权限提示条
  if (state?.error) {
    els.alertBox.hidden = false;
    els.alertText.textContent = state.error;
  } else {
    els.alertBox.hidden = true;
  }

  // 待批准连接请求
  renderPendingRequests(gw?.pendingPairRequests);

  // 开关与端口
  els.toggleLan.checked = listening;
  els.toggleAutoStart.checked = prefs.autoStart !== false;
  if (document.activeElement !== els.inputPort) {
    els.inputPort.value = String(gw?.configuredPort || prefs.lanPort || 14500);
  }

  // 网卡 IP 选择器（避免焦点在下拉框时刷新打断用户选择）
  const ifaces = Array.isArray(gw?.interfaces) ? gw.interfaces : [];
  if (document.activeElement !== els.selectIp) {
    els.selectIp.innerHTML = "";
    if (ifaces.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "未检测到局域网 IP";
      els.selectIp.appendChild(opt);
    } else {
      const autoOpt = document.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = `自动推荐 (${ifaces[0].address} · ${ifaces[0].name})`;
      els.selectIp.appendChild(autoOpt);
      for (const item of ifaces) {
        const opt = document.createElement("option");
        opt.value = item.address;
        opt.textContent = `${item.address} (${item.name})`;
        els.selectIp.appendChild(opt);
      }
      els.selectIp.value = gw?.preferredIp && ifaces.some((i) => i.address === gw.preferredIp)
        ? gw.preferredIp
        : "";
    }
  }

  // 本机 Hana 服务状态
  if (gw?.hanaServer?.connected) {
    const ver = gw.hanaServer.version ? `v${gw.hanaServer.version}` : "运行中";
    els.hanaMeta.textContent = `已对接本机 Hanako ${ver} (127.0.0.1:${gw.hanaServer.port})`;
  } else {
    els.hanaMeta.textContent = "本机 Hanako 服务未检测到（请保持软件处于运行状态）";
  }

  // 远程专网网卡与自定义远程地址渲染
  const remoteIfaces = Array.isArray(gw?.remoteInterfaces) ? gw.remoteInterfaces : [];
  if (remoteIfaces.length > 0) {
    const summary = remoteIfaces.map((r) => `${r.provider || "远程专网"} (${r.address})`).join("、");
    els.remoteDetectMeta.textContent = `已自动识别远程专网：${summary}（与局域网同时监听，多设备可并发接入）`;
    els.remoteDetectMeta.hidden = false;
  } else if (gw?.remoteOrigin) {
    els.remoteDetectMeta.textContent = `已配置自定义远程地址：${gw.remoteOrigin}（与局域网同时生效）`;
    els.remoteDetectMeta.hidden = false;
  } else {
    els.remoteDetectMeta.hidden = true;
  }

  if (document.activeElement !== els.selectRemoteIp) {
    els.selectRemoteIp.innerHTML = "";
    if (remoteIfaces.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "未检测到已连接的远程专网网卡";
      els.selectRemoteIp.appendChild(opt);
    } else {
      const autoOpt = document.createElement("option");
      autoOpt.value = "";
      autoOpt.textContent = `自动推荐 (${remoteIfaces[0].provider} · ${remoteIfaces[0].address})`;
      els.selectRemoteIp.appendChild(autoOpt);
      for (const item of remoteIfaces) {
        const opt = document.createElement("option");
        opt.value = item.address;
        opt.textContent = `${item.label || item.provider} (${item.address})`;
        els.selectRemoteIp.appendChild(opt);
      }
      els.selectRemoteIp.value = gw?.preferredRemoteIp && remoteIfaces.some((i) => i.address === gw.preferredRemoteIp)
        ? gw.preferredRemoteIp
        : "";
    }
  }
  if (document.activeElement !== els.inputRemoteOrigin) {
    els.inputRemoteOrigin.value = gw?.remoteOrigin || "";
  }
  els.btnClearRemote.hidden = !(gw?.remoteOrigin);
  els.remoteGuideBox.hidden = !(activeChannel === "remote" && remoteIfaces.length === 0 && !gw?.remoteOrigin);

  // 一次性配对状态与双模式二维码（根据“局域网 / 远程专网”标签显示对应地址与二维码）
  updateModeButtons(liveAvailable, liveVersion);
  const isRemote = activeChannel === "remote";
  const liveUrl = isRemote ? (gw?.remoteLiveUrl || "") : (gw?.liveUrl || "");
  const liteUrl = isRemote ? (gw?.remoteLiteUrl || "") : (gw?.liteUrl || gw?.mobileUrl || "");
  els.inputLiveUrl.value = liveUrl;
  els.inputMobileUrl.value = liteUrl;
  els.btnCopyLive.disabled = !liveUrl;
  els.btnCopyMobile.disabled = !liteUrl;
  els.btnStartPair.disabled = !listening;

  const pair = gw?.activePairCode && gw.activePairCode.expiresAt > Date.now() ? gw.activePairCode : null;
  if (listening && pair) {
    els.pairIdleBox.hidden = true;
    els.pairActiveBox.hidden = false;
    els.pairCodeVal.textContent = formatPairCode(pair.code);
    els.qrCaption.textContent = isRemote
      ? "远程专网一次性免密配对码（用完即废）"
      : "局域网一次性免密配对码（用完即废）";
    els.qrCaption.className = "qr-caption qr-caption-active";
    updatePairCountdown();
    if (!countdownTimer) {
      countdownTimer = setInterval(updatePairCountdown, 1000);
    }
  } else {
    els.pairIdleBox.hidden = false;
    els.pairActiveBox.hidden = true;
    els.qrCaption.textContent = listening
      ? (isRemote ? "远程专网入口二维码（支持电脑审批）" : "局域网入口二维码（支持电脑审批）")
      : "未开启监听";
    els.qrCaption.className = "qr-caption";
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  const activeUrl = qrTarget === "live" ? liveUrl : liteUrl;
  const activeOrigin = isRemote ? (gw?.remoteBaseOrigin || "") : "";
  const activeIpForQr = isRemote ? (gw?.activeRemoteIp || "") : (gw?.activeIp || "");
  if (listening && activeUrl && (activeOrigin || activeIpForQr)) {
    void loadQrImage({
      ip: activeIpForQr,
      port: gw.actualPort || gw.configuredPort || 14500,
      origin: activeOrigin,
      target: qrTarget,
      pairToken: pair?.token || "",
    });
  } else {
    qrLoadSeq++;
    clearQrImage();
    els.qrPlaceholder.hidden = false;
    els.qrPlaceholder.textContent = !listening
      ? "开启监听后显示二维码"
      : (isRemote ? "连接蒲公英 / Tailscale 或填写远程地址后显示二维码" : "未检测到局域网 IP");
  }

  // 已授权设备列表
  renderSessions(gw?.sessions);

  // 高级：长期访问密钥列表
  const keys = Array.isArray(gw?.keys) ? gw.keys : [];
  els.keyCount.textContent = String(keys.length);
  els.keyList.innerHTML = "";
  if (keys.length === 0) {
    const div = document.createElement("div");
    div.className = "empty-tip";
    div.textContent = "暂无长期访问密钥";
    els.keyList.appendChild(div);
  } else {
    for (const k of keys) {
      const row = document.createElement("div");
      row.className = "key-item";

      const main = document.createElement("div");
      main.className = "key-main";

      const title = document.createElement("div");
      title.className = "key-name";
      title.textContent = k.displayName || "访问密钥";

      const meta = document.createElement("div");
      meta.className = "key-meta";
      const used = k.lastUsedAt ? ` · 最近使用 ${formatTime(k.lastUsedAt)}` : " · 尚未使用";
      meta.textContent = `${k.prefix} · 创建于 ${formatTime(k.createdAt)}${used}`;

      main.appendChild(title);
      main.appendChild(meta);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-danger btn-sm";
      delBtn.textContent = "撤销";
      delBtn.addEventListener("click", () => revokeKey(k.id));

      row.appendChild(main);
      row.appendChild(delBtn);
      els.keyList.appendChild(row);
    }
  }

  // 密码登录状态
  if (gw?.account) {
    if (document.activeElement !== els.inputUsername) {
      els.inputUsername.value = gw.account.username || "hana";
    }
    const hasPwd = !!gw.account.passwordSet;
    els.pwdBadge.textContent = hasPwd ? "已启用" : "未设置";
    els.pwdBadge.className = hasPwd ? "badge badge-ok" : "badge badge-subtle";
    els.btnClearPwd.hidden = !hasPwd;
  }

  // 安全日志
  renderAuditLogs(gw?.auditLogs);

  // 平台防火墙提示
  if (gw?.platform === "darwin") {
    els.platformTip.textContent = "macOS 提示：如手机无法打开，请检查「系统设置 → 网络 → 防火墙」是否允许入站连接，并确保手机与 Mac 在同一 Wi-Fi 下。";
  } else if (gw?.platform === "win32") {
    els.platformTip.textContent = "Windows 提示：首次开启时如弹出 Windows 防火墙提示，请勾选「专用网络」并允许访问；并确保 Wi-Fi 网络不是受限公共网络。";
  } else {
    els.platformTip.textContent = "请确保手机与本机连接同一局域网，且系统防火墙已放行所选端口。";
  }
}

async function refreshState(silent = false) {
  try {
    const data = await apiJson("/state");
    renderState(data);
  } catch (err) {
    if (!silent) {
      els.alertBox.hidden = false;
      els.alertText.textContent = `读取状态失败：${err.message}`;
    }
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (document.hidden || busy) return;
    if (currentState?.gateway?.listening) {
      void refreshState(true);
    }
  }, 2500);
}

async function setBusy(flag) {
  busy = flag;
  els.toggleLan.disabled = flag;
  els.btnSaveNet.disabled = flag;
  els.btnCreateKey.disabled = flag;
}

async function handleToggleLan() {
  if (busy) return;
  const enabled = els.toggleLan.checked;
  const port = Number(els.inputPort.value) || 14500;
  const preferredIp = els.selectIp.value || "";
  await setBusy(true);
  try {
    const data = await apiJson("/toggle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled, port, preferredIp }),
    });
    renderState({
      ok: data.ok,
      prefs: data.prefs,
      permissionHint: data.permissionHint,
      error: data.error,
      gateway: data.gateway,
    });
    if (data.ok) {
      showToast(enabled ? "已开启局域网访问" : "已关闭局域网访问");
    } else if (data.error) {
      showToast(data.error);
    }
  } catch (err) {
    showToast(`操作失败：${err.message}`);
    await refreshState();
  } finally {
    await setBusy(false);
  }
}

async function handleSaveNet() {
  if (busy) return;
  const port = Number(els.inputPort.value) || 14500;
  if (port < 1024 || port > 65535) {
    showToast("端口范围应为 1024 ~ 65535");
    return;
  }
  await setBusy(true);
  try {
    const data = await apiJson("/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        port,
        preferredIp: els.selectIp.value || "",
        autoStart: els.toggleAutoStart.checked,
      }),
    });
    renderState({
      ok: data.ok,
      prefs: data.prefs,
      error: data.error,
      gateway: data.gateway || currentState?.gateway,
    });
    showToast(data.ok ? "网络设置已保存" : (data.error || "保存失败"));
  } catch (err) {
    showToast(`保存失败：${err.message}`);
  } finally {
    await setBusy(false);
  }
}

async function handleStartPair() {
  try {
    const data = await apiJson("/pair-code", { method: "POST" });
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast("已生成 2 分钟一次性配对码，直接扫码即可进入");
  } catch (err) {
    showToast(`生成失败：${err.message}`);
  }
}

async function handleCancelPair() {
  try {
    const data = await apiJson("/pair-code", { method: "DELETE" });
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast("已取消本次配对");
  } catch (err) {
    showToast(`取消失败：${err.message}`);
  }
}

async function handlePairDecision(id, approve) {
  try {
    const action = approve ? "approve" : "reject";
    const data = await apiJson(`/pair-requests/${encodeURIComponent(id)}/${action}`, { method: "POST" });
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast(approve ? "已允许该设备连接（将长期记住信任）" : "已拒绝该连接请求");
  } catch (err) {
    showToast(`处理失败：${err.message}`);
    await refreshState(true);
  }
}

async function handleRenameSession(id, nextName) {
  const trimmed = String(nextName || "").trim();
  if (!trimmed) {
    showToast("请输入设备备注名");
    return;
  }
  try {
    const data = await apiJson(`/sessions/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceName: trimmed }),
    });
    editingSessionId = null;
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast(`已将设备备注修改为「${trimmed}」`);
  } catch (err) {
    showToast(`修改备注失败：${err.message}`);
  }
}

async function handleKickSession(id) {
  try {
    const data = await apiJson(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast("已踢出该设备并断开其连接");
  } catch (err) {
    showToast(`踢出失败：${err.message}`);
  }
}

async function handleKickAll() {
  try {
    const data = await apiJson("/sessions", { method: "DELETE" });
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast("已强制下线全部设备");
  } catch (err) {
    showToast(`操作失败：${err.message}`);
  }
}

async function handleCreateKey() {
  const displayName = els.inputKeyName.value.trim() || "固定设备";
  try {
    const data = await apiJson("/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName, deviceKind: "mobile" }),
    });
    if (data?.secret) {
      els.inputNewSecret.value = data.secret;
      els.newSecretBox.hidden = false;
      els.inputKeyName.value = "";
      showToast("已生成访问密钥，请及时复制");
    }
    if (data?.status) {
      renderState({ ...currentState, gateway: data.status });
    } else {
      await refreshState();
    }
  } catch (err) {
    showToast(`生成密钥失败：${err.message}`);
  }
}

async function revokeKey(id) {
  try {
    const data = await apiJson(`/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (data?.status) {
      renderState({ ...currentState, gateway: data.status });
    } else {
      await refreshState();
    }
    showToast("已撤销该密钥");
  } catch (err) {
    showToast(`撤销失败：${err.message}`);
  }
}

async function handleSavePassword() {
  const username = els.inputUsername.value.trim() || "hana";
  const password = els.inputPassword.value;
  if (password.length < 6) {
    showToast("密码长度至少需要 6 位");
    return;
  }
  try {
    const data = await apiJson("/password", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    els.inputPassword.value = "";
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast("局域网密码已保存");
  } catch (err) {
    showToast(`保存密码失败：${err.message}`);
  }
}

async function handleClearPassword() {
  try {
    const data = await apiJson("/password", { method: "DELETE" });
    if (data?.status) renderState({ ...currentState, gateway: data.status });
    showToast("已关闭密码登录");
  } catch (err) {
    showToast(`操作失败：${err.message}`);
  }
}

function selectQrMode(nextMode) {
  qrTarget = nextMode === "live" ? "live" : "lite";
  if (currentState) renderState(currentState);
}

function selectAccessChannel(nextChannel) {
  activeChannel = nextChannel === "remote" ? "remote" : "lan";
  // 切到“远程专网”默认推荐极简视图（低带宽秒开）；切回“局域网”默认推荐新版界面
  qrTarget = activeChannel === "remote" ? "lite" : (currentState?.gateway?.liveRenderer?.available ? "live" : "lite");
  if (currentState) renderState(currentState);
}

async function handleSaveRemote(clearOrigin = false) {
  if (busy) return;
  const port = Number(els.inputPort.value) || 14500;
  const remoteOrigin = clearOrigin ? "" : els.inputRemoteOrigin.value.trim();
  const preferredRemoteIp = els.selectRemoteIp.value || "";
  await setBusy(true);
  try {
    const data = await apiJson("/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        port,
        preferredIp: els.selectIp.value || "",
        preferredRemoteIp,
        remoteOrigin,
        autoStart: els.toggleAutoStart.checked,
      }),
    });
    renderState({
      ok: data.ok,
      prefs: data.prefs,
      error: data.error,
      gateway: data.gateway || currentState?.gateway,
    });
    showToast(data.ok ? (clearOrigin ? "已清空自定义远程地址" : "远程专网配置已保存") : (data.error || "保存失败"));
  } catch (err) {
    showToast(`保存失败：${err.message}`);
  } finally {
    await setBusy(false);
  }
}

async function handleRunDoctor() {
  if (!els.btnDoctor || !els.doctorSection) return;
  els.btnDoctor.disabled = true;
  els.doctorSection.hidden = false;
  els.doctorBadge.textContent = "检测中…";
  els.doctorBadge.className = "badge badge-subtle";
  els.doctorList.innerHTML = '<div class="empty-tip">正在逐项检测端口、网卡与主服务连通性…</div>';
  try {
    const res = await apiJson("/doctor");
    const checks = Array.isArray(res?.checks) ? res.checks : [];
    if (res?.overall === "ok") {
      els.doctorBadge.textContent = "全部通过";
      els.doctorBadge.className = "badge badge-ok";
    } else if (res?.overall === "warn") {
      els.doctorBadge.textContent = "有提醒项";
      els.doctorBadge.className = "badge badge-subtle";
    } else {
      els.doctorBadge.textContent = "存在异常";
      els.doctorBadge.className = "badge badge-idle";
    }

    els.doctorList.innerHTML = "";
    if (checks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-tip";
      empty.textContent = res?.error || "诊断未能获取结果";
      els.doctorList.appendChild(empty);
    } else {
      const labelMap = { ok: "正常", warn: "注意", fail: "异常", info: "未配置" };
      for (const item of checks) {
        const row = document.createElement("div");
        row.className = "doctor-item";

        const main = document.createElement("div");
        main.className = "doctor-main";
        const title = document.createElement("div");
        title.className = "doctor-title";
        title.textContent = item.title || item.id;
        const sum = document.createElement("div");
        sum.className = "doctor-summary";
        sum.textContent = item.summary || "";
        main.appendChild(title);
        main.appendChild(sum);
        if (item.suggestion) {
          const tip = document.createElement("div");
          tip.className = "doctor-tip";
          tip.textContent = item.suggestion;
          main.appendChild(tip);
        }

        const tag = document.createElement("span");
        const st = item.status || "info";
        tag.className = `doctor-tag doctor-tag-${st}`;
        tag.textContent = labelMap[st] || st;

        row.appendChild(main);
        row.appendChild(tag);
        els.doctorList.appendChild(row);
      }
    }
  } catch (err) {
    els.doctorBadge.textContent = "诊断失败";
    els.doctorBadge.className = "badge badge-idle";
    els.doctorList.innerHTML = "";
    const fail = document.createElement("div");
    fail.className = "empty-tip";
    fail.textContent = `连接诊断失败：${err.message}`;
    els.doctorList.appendChild(fail);
  } finally {
    els.btnDoctor.disabled = false;
  }
}

// 绑定事件
els.btnDoctor.addEventListener("click", handleRunDoctor);
els.btnDoctorClose.addEventListener("click", () => { els.doctorSection.hidden = true; });
els.btnRefresh.addEventListener("click", () => refreshState(false));
els.btnRetry.addEventListener("click", () => refreshState(false));
els.toggleLan.addEventListener("change", handleToggleLan);
els.toggleAutoStart.addEventListener("change", handleSaveNet);
els.btnSaveNet.addEventListener("click", handleSaveNet);
els.netTabLan.addEventListener("click", () => selectAccessChannel("lan"));
els.netTabRemote.addEventListener("click", () => selectAccessChannel("remote"));
els.selectRemoteIp.addEventListener("change", () => handleSaveRemote(false));
els.btnSaveRemote.addEventListener("click", () => handleSaveRemote(false));
els.btnClearRemote.addEventListener("click", () => handleSaveRemote(true));
els.modeLive.addEventListener("click", () => selectQrMode("live"));
els.modeMobile.addEventListener("click", () => selectQrMode("lite"));
els.btnStartPair.addEventListener("click", handleStartPair);
els.btnCancelPair.addEventListener("click", handleCancelPair);
els.btnCopyPair.addEventListener("click", () => {
  const code = currentState?.gateway?.activePairCode?.code || "";
  copyText(code);
});
els.btnCopyLive.addEventListener("click", () => copyText(els.inputLiveUrl.value));
els.btnCopyMobile.addEventListener("click", () => copyText(els.inputMobileUrl.value));
els.btnKickAll.addEventListener("click", handleKickAll);
els.btnCreateKey.addEventListener("click", handleCreateKey);
els.btnCopySecret.addEventListener("click", () => copyText(els.inputNewSecret.value));
els.btnSavePwd.addEventListener("click", handleSavePassword);
els.btnClearPwd.addEventListener("click", handleClearPassword);

refreshState(false);
startPolling();
