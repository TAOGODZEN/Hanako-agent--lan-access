// Hana 局域网手机访问网关（跨平台 Windows / macOS，零原生依赖）
// 1. 对内监听 127.0.0.1:<controlPort>，供 Hana v2 App 卡片控制与查询状态
// 2. 对外监听 0.0.0.0:<lanPort>，托管 0.450 原版手机端 PWA 并将 API/WS 代理至本机最新版 Hana Server

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { generateQrSvg } from "../lib/qrcode-svg.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const LIVE_ASSET_REV = "v231";
const LITE_DIR = path.join(APP_ROOT, "lite-dist");
const ICON_FILE = path.join(APP_ROOT, "assets", "hanako-icon.png");
const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15000 });
const COMPRESSIBLE_EXTS = new Set([".js", ".mjs", ".css", ".json", ".svg", ".html", ".txt", ".webmanifest"]);
const liveAssetCache = new Map();

const SESSION_COOKIE_NAME = "hana_lan_session";
// 已验证设备默认长期信任（365 天，且每次访问自动滑动续期，直到在电脑端手动移除/下线）
const SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const SESSION_RENEW_INTERVAL_MS = 60 * 60 * 1000;
const WS_TICKET_TTL_MS = 60 * 1000;
const PAIR_CODE_TTL_MS = 120 * 1000;
const PAIR_REQ_TTL_MS = 120 * 1000;
const AUTH_MAX_FAILURES = 15;
const AUTH_LOCK_MS = 30 * 1000;
const MAX_AUDIT_LOGS = 25;
const MOBILE_SCOPES = ["chat", "resources.read", "files.read", "files.write"];
const DESKTOP_SCOPES = [
  "chat", "resources.read", "files.read", "files.write",
  "studio.owner", "settings.read", "settings.write",
];

// ── CLI 参数解析 ──
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith("--") && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      out[k.slice(2)] = argv[++i];
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const CONTROL_PORT = Number(args["control-port"]) || 0;
const DATA_DIR = path.resolve(args["data-dir"] || process.cwd());
const WEB_DIR = path.resolve(args["web-dir"] || path.join(APP_ROOT, "web-dist"));
const INITIAL_LAN_PORT = normalizePort(args["lan-port"], 14500);
const INITIAL_AUTO_LISTEN = args["auto-listen"] !== "false";

// 跨平台解析真实的 <HANA_HOME>（宿主可能重定向托管运行时的 HOME/USERPROFILE 到 .runtime-tmp）
function candidateHanaHomes() {
  const list = [
    args["hana-home"],
    process.env.HANA_HOME,
    // App 安装于 <HANA_HOME>/apps/<id>，往上两级即为真实 <HANA_HOME>
    path.resolve(APP_ROOT, "..", ".."),
    // App 数据目录于 <HANA_HOME>/app-data/<id>，往上两级即为真实 <HANA_HOME>
    path.resolve(DATA_DIR, "..", ".."),
    path.resolve(process.cwd(), "..", ".."),
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, ".hanako") : null,
    process.env.HOME ? path.join(process.env.HOME, ".hanako") : null,
    path.join(os.homedir(), ".hanako"),
  ].filter((v) => typeof v === "string" && v.trim());
  return Array.from(new Set(list.map((v) => path.resolve(v))));
}

function resolveHanaHome() {
  const candidates = candidateHanaHomes();
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "server-info.json"))) {
      return dir;
    }
  }
  return candidates[0] || path.join(os.homedir(), ".hanako");
}

let HANA_HOME = resolveHanaHome();

if (!CONTROL_PORT || CONTROL_PORT < 1024 || CONTROL_PORT > 65535) {
  console.error("[lan-gateway] invalid --control-port");
  process.exit(1);
}

// ── 持久化状态管理（密钥、密码、配置） ──
const STATE_FILE = path.join(DATA_DIR, "gateway-state.json");

function defaultState() {
  return {
    schemaVersion: 2,
    lanPort: INITIAL_LAN_PORT,
    preferredIp: "",
    preferredRemoteIp: "",
    remoteOrigin: "",
    keys: [],
    account: {
      username: "hana",
      passwordHash: null,
      passwordSalt: null,
      updatedAt: null,
    },
    sessions: [],
    auditLogs: [],
  };
}

function normalizeRemoteOrigin(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    const base = defaultState();
    return {
      ...base,
      ...parsed,
      schemaVersion: 2,
      lanPort: normalizePort(parsed?.lanPort, INITIAL_LAN_PORT),
      preferredIp: typeof parsed?.preferredIp === "string" ? parsed.preferredIp : "",
      preferredRemoteIp: typeof parsed?.preferredRemoteIp === "string" ? parsed.preferredRemoteIp : "",
      remoteOrigin: normalizeRemoteOrigin(parsed?.remoteOrigin || ""),
      keys: Array.isArray(parsed?.keys) ? parsed.keys : [],
      account: { ...base.account, ...(parsed?.account || {}) },
      sessions: Array.isArray(parsed?.sessions) ? parsed.sessions.filter((s) => s && s.expiresAt > Date.now()) : [],
      auditLogs: Array.isArray(parsed?.auditLogs) ? parsed.auditLogs.slice(-MAX_AUDIT_LOGS) : [],
    };
  } catch {
    return defaultState();
  }
}

function tightenPosixPermissions(targetPath, mode) {
  if (process.platform === "win32") return;
  try { fs.chmodSync(targetPath, mode); } catch { /* ignore */ }
}

function saveState(nextState) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  tightenPosixPermissions(DATA_DIR, 0o700);
  const payload = JSON.stringify(nextState, null, 2) + "\n";
  const tmp = `${STATE_FILE}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.writeSync(fd, payload, 0, "utf8");
    try { fs.fsyncSync(fd); } catch { /* ignore on virtual/network fs */ }
  } finally {
    fs.closeSync(fd);
  }
  tightenPosixPermissions(tmp, 0o600);
  try {
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    // Windows 杀软短时占锁兜底：回退覆盖写入并清理临时文件
    if (process.platform === "win32" && (err?.code === "EPERM" || err?.code === "EBUSY" || err?.code === "EACCES")) {
      fs.writeFileSync(STATE_FILE, payload, { encoding: "utf8", mode: 0o600 });
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    } else {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw err;
    }
  }
  tightenPosixPermissions(STATE_FILE, 0o600);
}

let state = loadState();
if (fs.existsSync(STATE_FILE)) {
  tightenPosixPermissions(STATE_FILE, 0o600);
}
if (args["lan-port"]) {
  state.lanPort = INITIAL_LAN_PORT;
  saveState(state);
}

// ── 密码学工具 ──
function hashSecret(secret, salt) {
  return crypto.scryptSync(String(secret), String(salt), 32).toString("hex");
}

function timingSafeEqualHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

function createKeyRecord({ displayName = "手机设备", deviceKind = "mobile" } = {}) {
  const id = `key_${crypto.randomBytes(8).toString("hex")}`;
  const rawSecret = `hana_lan_${crypto.randomBytes(20).toString("base64url")}`;
  const salt = crypto.randomBytes(16).toString("hex");
  const secretHash = hashSecret(rawSecret, salt);
  const record = {
    id,
    displayName: String(displayName || "手机设备").trim().slice(0, 60),
    deviceKind: deviceKind === "desktop" ? "desktop" : "mobile",
    prefix: rawSecret.slice(0, 14) + "…",
    secretHash,
    salt,
    scopes: deviceKind === "desktop" ? DESKTOP_SCOPES : MOBILE_SCOPES,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  state.keys.push(record);
  saveState(state);
  return { secret: rawSecret, record: sanitizeKey(record) };
}

function sanitizeKey(k) {
  return {
    id: k.id,
    displayName: k.displayName,
    deviceKind: k.deviceKind,
    prefix: k.prefix,
    scopes: k.scopes,
    createdAt: k.createdAt,
    lastUsedAt: k.lastUsedAt,
  };
}

function verifyDeviceKey(credential) {
  if (typeof credential !== "string") return null;
  // 清理手机端复制粘贴常带入的换行、空格与零宽字符（如微信/备忘录复制）
  const trimmed = credential.replace(/[\s\u200B-\u200D\uFEFF]+/g, "");
  if (!trimmed) return null;
  for (const k of state.keys) {
    const computed = hashSecret(trimmed, k.salt);
    if (timingSafeEqualHex(computed, k.secretHash)) {
      k.lastUsedAt = new Date().toISOString();
      saveState(state);
      return k;
    }
  }
  return null;
}

function verifyAccountPassword(username, password) {
  if (!state.account?.passwordHash || !state.account?.passwordSalt) return false;
  if (typeof username !== "string" || typeof password !== "string") return false;
  const expectedUser = (state.account.username || "hana").trim().toLowerCase();
  if (username.trim().toLowerCase() !== expectedUser) return false;
  const computed = hashSecret(password, state.account.passwordSalt);
  return timingSafeEqualHex(computed, state.account.passwordHash);
}

// ── 客户端信息、限流、一次性配对码、电脑审批与审计日志 ──
function getClientIp(req) {
  const raw = String(req?.socket?.remoteAddress || "").trim();
  if (!raw) return "unknown";
  if (raw.startsWith("::ffff:")) return raw.slice(7);
  if (raw === "::1") return "127.0.0.1";
  return raw;
}

function detectDeviceName(ua = "") {
  const s = String(ua || "");
  let osLabel = "未知设备";
  if (/iPhone/i.test(s)) osLabel = "iPhone";
  else if (/iPad/i.test(s)) osLabel = "iPad";
  else if (/Android/i.test(s)) {
    const m = s.match(/Android [^;)]+;\s*([^;)]+?)(?:\s+Build\/|[;)])/i);
    osLabel = m && m[1] && m[1].length <= 28 && !/^K$/i.test(m[1].trim())
      ? m[1].trim()
      : "Android 设备";
  } else if (/Macintosh|Mac OS X/i.test(s)) osLabel = "Mac";
  else if (/Windows/i.test(s)) osLabel = "Windows 电脑";
  else if (/Linux/i.test(s)) osLabel = "Linux 设备";

  let browser = "";
  if (/MicroMessenger/i.test(s)) browser = "微信";
  else if (/EdgA?|EdgiOS/i.test(s)) browser = "Edge";
  else if (/CriOS|Chrome/i.test(s)) browser = "Chrome";
  else if (/FxiOS|Firefox/i.test(s)) browser = "Firefox";
  else if (/Safari/i.test(s)) browser = "Safari";

  return browser ? `${osLabel} · ${browser}` : osLabel;
}

function appendAuditLog({ type = "info", ip = "", deviceName = "", detail = "" }) {
  if (!Array.isArray(state.auditLogs)) state.auditLogs = [];
  state.auditLogs.push({
    id: `log_${crypto.randomBytes(4).toString("hex")}`,
    time: new Date().toISOString(),
    type,
    ip: String(ip || ""),
    deviceName: String(deviceName || ""),
    detail: String(detail || ""),
  });
  if (state.auditLogs.length > MAX_AUDIT_LOGS) {
    state.auditLogs = state.auditLogs.slice(-MAX_AUDIT_LOGS);
  }
  saveState(state);
}

// IP 级防暴力破解限流
const authFailuresByIp = new Map();
function checkAuthRateLimit(ip) {
  const key = ip || "unknown";
  const rec = authFailuresByIp.get(key);
  if (!rec) return { allowed: true, retryAfterSec: 0 };
  const now = Date.now();
  if (rec.lockedUntil && rec.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((rec.lockedUntil - now) / 1000) };
  }
  if (rec.lockedUntil && rec.lockedUntil <= now) {
    authFailuresByIp.delete(key);
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordAuthFailure(ip, deviceName, reason) {
  const key = ip || "unknown";
  const now = Date.now();
  const prev = authFailuresByIp.get(key);
  const count = (prev && now - prev.lastAt < AUTH_LOCK_MS) ? prev.count + 1 : 1;
  const lockedUntil = count >= AUTH_MAX_FAILURES ? now + AUTH_LOCK_MS : 0;
  authFailuresByIp.set(key, { count, lastAt: now, lockedUntil });
  if (lockedUntil) {
    appendAuditLog({
      type: "warn",
      ip: key,
      deviceName,
      detail: `连续验证失败 ${count} 次，已短暂冷却 30 秒（${reason}）`,
    });
  } else if (count >= 5) {
    appendAuditLog({
      type: "warn",
      ip: key,
      deviceName,
      detail: `验证失败第 ${count} 次（${reason}）`,
    });
  }
}

function clearAuthFailure(ip) {
  if (ip) authFailuresByIp.delete(ip);
}

// 一次性扫码配对码（120 秒有效，用完即废）
let activePairCode = null;
function getActivePairCode() {
  if (activePairCode && activePairCode.expiresAt <= Date.now()) {
    activePairCode = null;
  }
  return activePairCode;
}

function createPairCode() {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const token = crypto.randomBytes(18).toString("base64url");
  const now = Date.now();
  activePairCode = {
    code,
    token,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + PAIR_CODE_TTL_MS,
  };
  return activePairCode;
}

function consumePairToken(token) {
  const cur = getActivePairCode();
  if (!cur || typeof token !== "string" || !token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(cur.token);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  activePairCode = null;
  return true;
}

function consumeSixDigitPairCode(rawCode) {
  const cur = getActivePairCode();
  if (!cur || typeof rawCode !== "string") return false;
  const normalized = rawCode.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return false;
  const a = Buffer.from(normalized);
  const b = Buffer.from(cur.code);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  activePairCode = null;
  return true;
}

// 电脑端主动审批连接请求（手机请求 -> 电脑点“允许”）
const pendingPairRequests = new Map();
function prunePairRequests() {
  const now = Date.now();
  for (const [id, item] of pendingPairRequests.entries()) {
    if (item.expiresAt <= now) pendingPairRequests.delete(id);
  }
}

function createPairRequest({ ip, userAgent }) {
  prunePairRequests();
  // 同一 IP 若已有待审批请求，先清理旧的防止刷屏
  for (const [id, item] of pendingPairRequests.entries()) {
    if (item.ip === ip && item.status === "pending") {
      pendingPairRequests.delete(id);
    }
  }
  if (pendingPairRequests.size >= 8) {
    const oldest = pendingPairRequests.keys().next().value;
    if (oldest) pendingPairRequests.delete(oldest);
  }
  const now = Date.now();
  const id = `req_${crypto.randomBytes(6).toString("hex")}`;
  const verifyCode = String(crypto.randomInt(0, 10000)).padStart(4, "0");
  const claimSecret = crypto.randomBytes(20).toString("base64url");
  const deviceName = detectDeviceName(userAgent);
  const rec = {
    id,
    verifyCode,
    claimSecret,
    deviceName,
    ip,
    userAgent: String(userAgent || "").slice(0, 160),
    status: "pending",
    createdAt: new Date(now).toISOString(),
    expiresAt: now + PAIR_REQ_TTL_MS,
  };
  pendingPairRequests.set(id, rec);
  return rec;
}

function listPendingPairRequests() {
  prunePairRequests();
  const out = [];
  for (const item of pendingPairRequests.values()) {
    if (item.status === "pending") {
      out.push({
        id: item.id,
        verifyCode: item.verifyCode,
        deviceName: item.deviceName,
        ip: item.ip,
        createdAt: item.createdAt,
        expiresAt: item.expiresAt,
      });
    }
  }
  return out;
}

// 按 sessionId 追踪活跃 WebSocket，踢出设备时实时断开连接
const sessionWsMap = new Map();
function trackSessionWs(sessionId, socket) {
  if (!sessionId) return;
  let set = sessionWsMap.get(sessionId);
  if (!set) {
    set = new Set();
    sessionWsMap.set(sessionId, set);
  }
  set.add(socket);
  const cleanup = () => {
    const s = sessionWsMap.get(sessionId);
    if (s) {
      s.delete(socket);
      if (s.size === 0) sessionWsMap.delete(sessionId);
    }
  };
  socket.on("close", cleanup);
  socket.on("error", cleanup);
}

function kickSessionSockets(sessionId) {
  const set = sessionWsMap.get(sessionId);
  if (!set) return;
  for (const sock of set) {
    try { sock.destroy(); } catch { /* ignore */ }
  }
  sessionWsMap.delete(sessionId);
}

function kickAllSessionSockets() {
  for (const set of sessionWsMap.values()) {
    for (const sock of set) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
  }
  sessionWsMap.clear();
}

// ── Web 持久化信任设备会话与 WS 一次性票据 ──
const AUTH_METHOD_LABELS = {
  qr_pair: "扫码配对",
  pair_code: "配对码",
  host_approval: "电脑审批",
  password: "账号密码",
  device_key: "访问密钥",
};

function createSessionRecord({ keyId = null, principal, userAgent = "", ip = "", deviceName = "", authMethod = "device_key", networkScope = "lan", networkLabel = "局域网" }) {
  const token = crypto.randomBytes(24).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const resolvedName = String(deviceName || detectDeviceName(userAgent)).trim().slice(0, 60);
  const id = `sess_${crypto.randomBytes(6).toString("hex")}`;
  state.sessions = state.sessions.filter((s) => s.expiresAt > now).slice(-49);
  const rec = {
    id,
    keyId,
    tokenHash,
    principal,
    deviceName: resolvedName,
    ip: String(ip || ""),
    networkScope: networkScope === "remote" ? "remote" : "lan",
    networkLabel: String(networkLabel || (networkScope === "remote" ? "远程专网" : "局域网")),
    authMethod,
    userAgent: String(userAgent || "").slice(0, 160),
    createdAt: new Date(now).toISOString(),
    lastSeenAt: new Date(now).toISOString(),
    expiresAt,
  };
  state.sessions.push(rec);
  saveState(state);
  return { id, token, expiresAt: new Date(expiresAt).toISOString(), session: rec };
}

function sanitizeSession(s) {
  const wsSet = sessionWsMap.get(s.id);
  const onlineCount = wsSet ? wsSet.size : 0;
  return {
    id: s.id,
    keyId: s.keyId || null,
    deviceName: s.deviceName || detectDeviceName(s.userAgent),
    ip: s.ip || "",
    networkScope: s.networkScope === "remote" ? "remote" : "lan",
    networkLabel: s.networkLabel || (s.networkScope === "remote" ? "远程专网" : "局域网"),
    authMethod: s.authMethod || (s.keyId ? "device_key" : "password"),
    authMethodLabel: AUTH_METHOD_LABELS[s.authMethod] || (s.keyId ? "访问密钥" : "信任设备"),
    createdAt: s.createdAt,
    lastSeenAt: s.lastSeenAt || s.createdAt,
    expiresAt: new Date(s.expiresAt).toISOString(),
    online: onlineCount > 0,
    onlineCount,
  };
}

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of String(cookieHeader).split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

function authenticateCookie(cookieHeader, req = null) {
  const cookies = parseCookies(cookieHeader);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const now = Date.now();
  const hit = state.sessions.find((s) => s.tokenHash === tokenHash && s.expiresAt > now);
  if (!hit) return null;
  if (hit.keyId && !state.keys.some((k) => k.id === hit.keyId)) {
    return null;
  }
  // 滑动续期：已验证设备持续活跃时自动顺延信任有效期，无需再次验证
  const lastSeenMs = hit.lastSeenAt ? Date.parse(hit.lastSeenAt) : 0;
  let renewedCookie = null;
  if (!lastSeenMs || now - lastSeenMs > SESSION_RENEW_INTERVAL_MS) {
    hit.lastSeenAt = new Date(now).toISOString();
    hit.expiresAt = now + SESSION_TTL_MS;
    if (req) {
      const ip = getClientIp(req);
      if (ip && ip !== "unknown") {
        hit.ip = ip;
        const netInfo = classifyClientNetwork(ip, req);
        hit.networkScope = netInfo.scope;
        hit.networkLabel = netInfo.label;
      }
    }
    saveState(state);
    renewedCookie = buildSessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), isHttpsRequest(req));
  }
  return { session: hit, renewedCookie };
}

function authenticateRequestWithMeta(req) {
  const cookieAuth = authenticateCookie(req.headers.cookie, req);
  if (cookieAuth) {
    return {
      principal: cookieAuth.session.principal,
      sessionId: cookieAuth.session.id,
      renewedCookie: cookieAuth.renewedCookie,
    };
  }
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) {
    const key = verifyDeviceKey(auth.slice(7));
    if (key) {
      return {
        principal: buildPrincipalFromKey(key),
        sessionId: null,
        renewedCookie: null,
      };
    }
  }
  return null;
}

function authenticateRequest(req) {
  const res = authenticateRequestWithMeta(req);
  return res ? res.principal : null;
}

function buildPrincipalForTrustedDevice(deviceName) {
  const info = readHanaServerInfo();
  return {
    kind: "device",
    credentialKind: "trusted_device",
    connectionKind: "lan",
    trustState: "lan",
    serverId: info?.serverId || "hana-local",
    serverNodeId: info?.serverNodeId || info?.serverId || "hana-local",
    userId: info?.userId || "local-user",
    studioId: info?.studioId || "local-studio",
    deviceName: deviceName || "Trusted Device",
    scopes: DESKTOP_SCOPES,
  };
}

function buildPrincipalFromKey(key) {
  const info = readHanaServerInfo();
  return {
    kind: "device",
    credentialKind: "device_credential",
    connectionKind: "lan",
    trustState: "lan",
    serverId: info?.serverId || "hana-local",
    serverNodeId: info?.serverNodeId || info?.serverId || "hana-local",
    userId: info?.userId || "local-user",
    studioId: info?.studioId || "local-studio",
    deviceId: key.id,
    credentialId: key.id,
    scopes: key.scopes || MOBILE_SCOPES,
  };
}

function buildPrincipalFromPassword(username) {
  const info = readHanaServerInfo();
  return {
    kind: "account_user",
    credentialKind: "user_session",
    connectionKind: "lan",
    trustState: "lan",
    serverId: info?.serverId || "hana-local",
    serverNodeId: info?.serverNodeId || info?.serverId || "hana-local",
    userId: info?.userId || username || "local-user",
    studioId: info?.studioId || "local-studio",
    scopes: MOBILE_SCOPES,
  };
}

const wsTickets = new Map();
function issueWsTicket(principal, sessionId = null) {
  const now = Date.now();
  for (const [k, v] of wsTickets.entries()) {
    if (v.expiresAt <= now) wsTickets.delete(k);
  }
  const ticket = crypto.randomBytes(24).toString("base64url");
  const expiresAt = now + WS_TICKET_TTL_MS;
  wsTickets.set(ticket, { principal, sessionId, expiresAt });
  return { ticket, expiresAt: new Date(expiresAt).toISOString() };
}

function consumeWsTicket(ticket) {
  if (!ticket) return null;
  const rec = wsTickets.get(ticket);
  if (!rec) return null;
  wsTickets.delete(ticket);
  if (rec.expiresAt <= Date.now()) return null;
  return rec;
}

// ── 动态读取本机 Hana Server 信息（server-info.json） ──
let cachedServerInfo = null;
let cachedServerInfoAt = 0;

function readHanaServerInfo(force = false) {
  const now = Date.now();
  if (!force && cachedServerInfo && now - cachedServerInfoAt < 3000) {
    return cachedServerInfo;
  }
  // 每次重读时重新探测候选目录，防止启动初期 server-info.json 尚未命中
  const homes = [HANA_HOME, ...candidateHanaHomes()];
  const seen = new Set();
  for (const home of homes) {
    if (!home || seen.has(home)) continue;
    seen.add(home);
    const infoPath = path.join(home, "server-info.json");
    try {
      const raw = fs.readFileSync(infoPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && Number.isInteger(parsed.port) && parsed.port > 0) {
        HANA_HOME = home;
        cachedServerInfo = parsed;
        cachedServerInfoAt = now;
        return parsed;
      }
    } catch {
      // try next candidate
    }
  }
  cachedServerInfo = null;
  cachedServerInfoAt = now;
  return null;
}

// ── 跨平台局域网 & 远程专网 IP 智能识别（Windows / macOS） ──
const VM_VIRTUAL_IFACE_RE = /(wsl|vethernet|hyper-v|vmware|virtualbox|vbox|docker|bridge|loopback|npcap|llw|awdl)/i;
const PROXY_TUN_IFACE_RE = /(mihomo|clash|flclash|v2ray|sing-?box|shadowrocket|surge|stash|loon|quantumult|nekoray|hiddify|nekobox)/i;

function isCgnat100Ip(ip) {
  const m = String(ip || "").match(/^100\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

function isBenchmark198Ip(ip) {
  const m = String(ip || "").match(/^198\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const second = Number(m[1]);
  return second === 18 || second === 19;
}

function isPrivateLanIpv4(ip) {
  if (ip.startsWith("192.168.")) return 3;
  if (ip.startsWith("10.")) return 2;
  const m = ip.match(/^172\.(\d+)\./);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return 2;
  }
  if (ip.startsWith("169.254.")) return -2;
  return 0;
}

function detectRemoteMeshProvider(ifaceName, ip) {
  const name = String(ifaceName || "");
  if (/tailscale/i.test(name) || isCgnat100Ip(ip)) {
    return { provider: "Tailscale", label: "Tailscale 专网", priority: 30 };
  }
  if (/(oray|pgy|pugongying|awvpn|sunlogin|贝锐|蒲公英)/i.test(name)) {
    return { provider: "贝锐蒲公英", label: "贝锐蒲公英专网", priority: 28 };
  }
  if (/(easytier|^et\d+$)/i.test(name)) {
    return { provider: "EasyTier", label: "EasyTier 专网", priority: 26 };
  }
  if (/(zerotier|^zt[0-9a-z]+)/i.test(name)) {
    return { provider: "ZeroTier", label: "ZeroTier 专网", priority: 24 };
  }
  if (/(wireguard|^wg\d+$)/i.test(name)) {
    return { provider: "WireGuard", label: "WireGuard 专网", priority: 22 };
  }
  if (/(utun|tun\d+|tap\d+|vpn)/i.test(name) && !VM_VIRTUAL_IFACE_RE.test(name) && !PROXY_TUN_IFACE_RE.test(name)) {
    return { provider: "远程专网", label: "虚拟专网", priority: 15 };
  }
  return null;
}

function listNetworkInterfaces() {
  const ifaces = os.networkInterfaces();
  const lanList = [];
  const remoteList = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    for (const entry of entries || []) {
      if (!entry || entry.internal) continue;
      if (entry.family !== "IPv4" && entry.family !== 4) continue;
      const addr = entry.address;
      if (!addr || addr === "127.0.0.1") continue;
      // 忽略未连接时的 APIPA 链路地址（如断连后的 Tailscale 169.254.x.x）与代理软件 TUN 假网段（198.18.0.0/15）
      if (addr.startsWith("169.254.") || isBenchmark198Ip(addr) || PROXY_TUN_IFACE_RE.test(name)) continue;

      const remoteHit = detectRemoteMeshProvider(name, addr);
      if (remoteHit) {
        remoteList.push({
          name,
          address: addr,
          kind: "remote",
          provider: remoteHit.provider,
          label: remoteHit.label,
          score: remoteHit.priority,
        });
        continue;
      }

      if (VM_VIRTUAL_IFACE_RE.test(name)) continue;
      const privScore = isPrivateLanIpv4(addr);
      if (privScore <= 0) continue;
      let score = privScore * 10;
      if (process.platform === "darwin" && /^en0$/i.test(name)) score += 15;
      else if (process.platform === "darwin" && /^en\d+$/i.test(name)) score += 8;
      if (process.platform === "win32" && /(wi-?fi|wlan|以太网|ethernet)/i.test(name)) score += 12;
      lanList.push({ name, address: addr, kind: "lan", provider: "局域网", label: name, score });
    }
  }
  const dedupeSort = (arr) => {
    arr.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));
    const seen = new Set();
    return arr.filter((c) => {
      if (seen.has(c.address)) return false;
      seen.add(c.address);
      return true;
    });
  };
  return {
    lan: dedupeSort(lanList),
    remote: dedupeSort(remoteList),
  };
}

function listLanInterfaces() {
  return listNetworkInterfaces().lan;
}

function listRemoteInterfaces() {
  return listNetworkInterfaces().remote;
}

function resolvePrimaryLanIp() {
  const list = listLanInterfaces();
  if (state.preferredIp && list.some((i) => i.address === state.preferredIp)) {
    return state.preferredIp;
  }
  return list[0]?.address || "";
}

function resolvePrimaryRemoteIp() {
  const list = listRemoteInterfaces();
  if (state.preferredRemoteIp && list.some((i) => i.address === state.preferredRemoteIp)) {
    return state.preferredRemoteIp;
  }
  return list[0]?.address || "";
}

function isHttpsRequest(req) {
  if (!req) return false;
  const xfp = String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (xfp === "https") return true;
  const fwd = String(req.headers?.forwarded || "").toLowerCase();
  if (fwd.includes("proto=https")) return true;
  return false;
}

function classifyClientNetwork(ip, req = null) {
  const cleanIp = String(ip || "").trim();
  const hostHeader = String(req?.headers?.host || "").toLowerCase();
  const hostOnly = hostHeader.replace(/:\d+$/, "");
  // 1. 经过自定义远程域名 / HTTPS 反代接入（如 tailscale serve / FRP）
  if (isHttpsRequest(req) || req?.headers?.["x-forwarded-for"]) {
    return { scope: "remote", label: "远程专网" };
  }
  if (state.remoteOrigin) {
    try {
      const u = new URL(state.remoteOrigin);
      if (u.hostname.toLowerCase() === hostOnly) {
        return { scope: "remote", label: "远程专网" };
      }
    } catch { /* ignore */ }
  }
  // 2. 命中 Tailscale CGNAT 或已识别远程专网虚拟网卡（按访问 Host 或客户端 IP 同网段判断）
  const remotes = listRemoteInterfaces();
  for (const r of remotes) {
    if (hostOnly === r.address) {
      return { scope: "remote", label: r.provider || "远程专网" };
    }
    const prefix16 = r.address.split(".").slice(0, 2).join(".") + ".";
    if (cleanIp.startsWith(prefix16) && !cleanIp.startsWith("192.168.")) {
      return { scope: "remote", label: r.provider || "远程专网" };
    }
  }
  if (isCgnat100Ip(cleanIp) || isCgnat100Ip(hostOnly)) {
    return { scope: "remote", label: "Tailscale" };
  }
  return { scope: "lan", label: "局域网" };
}

// ── 静态文件服务（0.450 原版手机端 PWA） ──
const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function guessMime(filePath) {
  return MIME_MAP[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

// ── 动态定位本机当前激活的最新版 Hana Renderer（支持 Windows / macOS，自动跟随官方更新） ──
let cachedLiveRenderer = null;
let cachedLiveRendererAt = 0;

function resolveLiveRenderer(force = false) {
  const now = Date.now();
  if (!force && cachedLiveRenderer && now - cachedLiveRendererAt < 5000) {
    return cachedLiveRenderer;
  }
  const homes = [HANA_HOME, ...candidateHanaHomes()];
  const seen = new Set();
  for (const home of homes) {
    if (!home || seen.has(home)) continue;
    seen.add(home);
    // 1. 优先读取 artifacts/desktop-target.json 里的当前激活版本
    const targetFile = path.join(home, "artifacts", "desktop-target.json");
    try {
      const target = JSON.parse(fs.readFileSync(targetFile, "utf8"));
      const r = target?.current?.renderer;
      if (r?.versionDir && fs.existsSync(path.join(r.versionDir, "index.html"))) {
        cachedLiveRenderer = { dir: path.resolve(r.versionDir), version: r.version || "" };
        cachedLiveRendererAt = now;
        return cachedLiveRenderer;
      }
    } catch { /* fallback to scan */ }

    // 2. 兜底扫描 artifacts/renderer/ 下含 index.html 的最新目录
    const rendererRoot = path.join(home, "artifacts", "renderer");
    try {
      const entries = fs.readdirSync(rendererRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const full = path.join(rendererRoot, e.name);
          const idx = path.join(full, "index.html");
          if (!fs.existsSync(idx)) return null;
          return { dir: full, name: e.name, mtime: fs.statSync(idx).mtimeMs };
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime);
      if (entries[0]) {
        const verMatch = entries[0].name.match(/^([0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.]+)?)/i);
        cachedLiveRenderer = { dir: entries[0].dir, version: verMatch ? verMatch[1] : "" };
        cachedLiveRendererAt = now;
        return cachedLiveRenderer;
      }
    } catch { /* try next home */ }
  }
  cachedLiveRenderer = null;
  cachedLiveRendererAt = now;
  return null;
}

function safeResolveFileIn(baseDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(relPath || ""));
  } catch {
    return null;
  }
  decoded = decoded.replace(/^\.\/+/, "").replace(/\/{2,}/g, "/");
  if (!decoded || decoded.includes("\\") || decoded.startsWith("/") || decoded.includes("\0")) return null;
  const parts = decoded.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  const root = path.resolve(baseDir);
  const full = path.resolve(root, ...parts);
  if (!full.startsWith(root + path.sep) && full !== root) return null;
  try {
    const stat = fs.statSync(full);
    if (!stat.isFile()) return null;
    return full;
  } catch {
    return null;
  }
}

function patchLiveBundleForLan(code) {
  let out = code;
  // 1. 本地连接 baseUrl / wsUrl 改为动态跟随当前浏览器 origin，彻底修复所有沙箱 App iframe（设置内插件卡片、日报等）
  //    因 postMessage origin 不匹配（127.0.0.1 !== 局域网 IP）而超时加载失败的问题
  out = out.replace(
    /baseUrl:`http:\/\/127\.0\.0\.1:\$\{([^}]+)\}`,wsUrl:`ws:\/\/127\.0\.0\.1:\$\{([^}]+)\}`/g,
    'baseUrl:(typeof window<"u"&&window.location&&/^https?:$/.test(window.location.protocol)?window.location.origin:`http://127.0.0.1:${$1}`),wsUrl:(typeof window<"u"&&window.location&&/^https?:$/.test(window.location.protocol)?`${window.location.protocol==="https:"?"wss:":"ws:"}//${window.location.host}`:`ws://127.0.0.1:${$2}`)',
  );
  // 2. 允许当前局域网 origin 主机名通过本地连接 loopback 校验（Bi / lA / isLoopback）
  out = out.replace(
    /([A-Za-z_$][\w$]*)==="localhost"\|\|\1==="127\.0\.0\.1"\|\|\1==="::1"\|\|\1==="\[::1\]"/g,
    '($1==="localhost"||$1==="127.0.0.1"||$1==="::1"||$1==="[::1]"||(typeof window<"u"&&window.location&&$1===window.location.hostname.toLowerCase()))',
  );
  // 3. 允许当前局域网 origin 主机名通过 loopback Set 校验
  out = out.replace(
    /new Set\(\["127\.0\.0\.1","localhost","::1","\[::1\]"\]\)/g,
    'new Set(["127.0.0.1","localhost","::1","[::1]",...(typeof window<"u"&&window.location?[window.location.hostname.toLowerCase()]:[])])',
  );
  // 4. document-font-bootstrap 字体请求改走当前同源 origin
  out = out.replace(
    /fetch\(`http:\/\/127\.0\.0\.1:\$\{([A-Za-z_$][\w$]*)\}\$\{([A-Za-z_$][\w$]*)\}`/g,
    'fetch((typeof window<"u"&&window.location&&/^https?:$/.test(window.location.protocol)?`${window.location.origin}${$2}`:`http://127.0.0.1:${$1}${$2}`)',
  );
  return out;
}

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req?.headers?.["accept-encoding"] || ""));
}

function streamStaticFile(req, res, filePath, cacheControl = "no-cache", { patchLiveJs = false } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = guessMime(filePath);
  const canGzip = COMPRESSIBLE_EXTS.has(ext) && stat.size >= 1024 && acceptsGzip(req);

  if (patchLiveJs && ext === ".js") {
    const cacheKey = `${filePath}:${stat.mtimeMs}:${stat.size}`;
    let entry = liveAssetCache.get(cacheKey);
    if (!entry) {
      const rawText = fs.readFileSync(filePath, "utf8");
      const patched = patchLiveBundleForLan(rawText);
      const rawBuf = Buffer.from(patched, "utf8");
      const gzBuf = rawBuf.length >= 1024 ? zlib.gzipSync(rawBuf, { level: 6 }) : null;
      entry = { rawBuf, gzBuf };
      if (liveAssetCache.size >= 80) {
        const firstKey = liveAssetCache.keys().next().value;
        if (firstKey) liveAssetCache.delete(firstKey);
      }
      liveAssetCache.set(cacheKey, entry);
    }
    const useGz = !!entry.gzBuf && acceptsGzip(req);
    const outBuf = useGz ? entry.gzBuf : entry.rawBuf;
    const hdrs = {
      "Content-Type": mime,
      "Content-Length": String(outBuf.length),
      "Cache-Control": cacheControl,
      "Accept-Ranges": "none",
      Vary: "Accept-Encoding",
    };
    if (useGz) hdrs["Content-Encoding"] = "gzip";
    res.writeHead(200, hdrs);
    res.end(req && req.method === "HEAD" ? undefined : outBuf);
    return;
  }

  if (canGzip) {
    const cacheKey = `gz:${filePath}:${stat.mtimeMs}:${stat.size}`;
    let gzBuf = liveAssetCache.get(cacheKey);
    if (!gzBuf) {
      gzBuf = zlib.gzipSync(fs.readFileSync(filePath), { level: 6 });
      if (liveAssetCache.size >= 80) {
        const firstKey = liveAssetCache.keys().next().value;
        if (firstKey) liveAssetCache.delete(firstKey);
      }
      liveAssetCache.set(cacheKey, gzBuf);
    }
    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Length": String(gzBuf.length),
      "Content-Encoding": "gzip",
      "Cache-Control": cacheControl,
      "Accept-Ranges": "none",
      Vary: "Accept-Encoding",
    });
    res.end(req && req.method === "HEAD" ? undefined : gzBuf);
    return;
  }

  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": String(stat.size),
    "Cache-Control": cacheControl,
    "Accept-Ranges": "none",
  });
  if (req && req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

function safeResolveWebFile(relPath) {
  return safeResolveFileIn(LITE_DIR, relPath);
}

const BUILTIN_THEME_LEGACY_ALIASES = {
  "claude-design": "new-warm-paper",
};

function fetchUpstreamText(info, apiPath, accept = "*/*") {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port: info.port,
      path: apiPath,
      method: "GET",
      agent: upstreamAgent,
      headers: {
        Authorization: `Bearer ${info.token || ""}`,
        Accept: accept,
      },
      timeout: 5000,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          status: res.statusCode || 500,
          text: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("upstream_timeout")));
    req.end();
  });
}

async function fetchHostAppearance() {
  const info = readHanaServerInfo();
  if (!info) return null;
  try {
    const up = await fetchUpstreamJson(info, "/api/preferences/appearance");
    if (up.status === 200 && up.json?.appearance && typeof up.json.appearance === "object") {
      return up.json.appearance;
    }
  } catch { /* ignore when host is unreachable or older */ }
  return null;
}

function resolveHostBuiltInThemeSlug(themeId, live) {
  if (typeof themeId !== "string" || !themeId) return null;
  const mapped = BUILTIN_THEME_LEGACY_ALIASES[themeId] || themeId;
  if (mapped === "auto" || !/^[a-z0-9-]+$/i.test(mapped)) return null;
  const rel = `themes/${mapped}.css`;
  if ((live && safeResolveFileIn(live.dir, rel)) || safeResolveWebFile(rel)) {
    return mapped;
  }
  return null;
}

async function fetchHostThemeCss(appearance) {
  const themeId = typeof appearance?.theme === "string" ? appearance.theme : "";
  const info = readHanaServerInfo();
  if (info) {
    try {
      const qs = themeId ? `?theme=${encodeURIComponent(themeId)}` : "";
      const up = await fetchUpstreamText(info, `/api/apps/theme.css${qs}`, "text/css");
      if (up.status === 200 && up.text && up.text.includes("--bg")) {
        return up.text;
      }
    } catch { /* fallback to local theme css */ }
  }
  const live = resolveLiveRenderer();
  const slug = resolveHostBuiltInThemeSlug(themeId, live) || "warm-paper";
  const rel = `themes/${slug}.css`;
  const cssPath = (live && safeResolveFileIn(live.dir, rel)) || safeResolveWebFile(rel);
  if (!cssPath) return "";
  try {
    const raw = fs.readFileSync(cssPath, "utf8");
    return raw.replace(/\[data-theme="[^"]+"\]/g, ":root");
  } catch {
    return "";
  }
}

function buildServerAppearanceScript(appearance) {
  const payload = appearance && typeof appearance === "object" ? appearance : null;
  return `(function () {
  // 局域网 HTTP 非安全上下文下（http://192.168.x.x）浏览器默认不暴露 crypto.randomUUID，
  // 提前在所有脚本之前注入 RFC 4122 v4 兼容实现，避免内置日报、预览、设置等组件崩溃为“此区域暂时无法显示”
  (function () {
    function uuidV4() {
      var b = new Uint8Array(16);
      if (typeof crypto === "object" && crypto && typeof crypto.getRandomValues === "function") {
        crypto.getRandomValues(b);
      } else {
        for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
      }
      b[6] = (b[6] & 15) | 64;
      b[8] = (b[8] & 63) | 128;
      var h = [];
      for (var j = 0; j < 16; j++) h.push((b[j] + 256).toString(16).slice(1));
      return h[0]+h[1]+h[2]+h[3]+"-"+h[4]+h[5]+"-"+h[6]+h[7]+"-"+h[8]+h[9]+"-"+h[10]+h[11]+h[12]+h[13]+h[14]+h[15];
    }
    try {
      if (typeof Crypto !== "undefined" && Crypto.prototype && typeof Crypto.prototype.randomUUID !== "function") {
        Object.defineProperty(Crypto.prototype, "randomUUID", { value: uuidV4, configurable: true, writable: true });
      }
    } catch (e) {}
    try {
      if (typeof crypto === "object" && crypto && typeof crypto.randomUUID !== "function") {
        try { Object.defineProperty(crypto, "randomUUID", { value: uuidV4, configurable: true, writable: true }); }
        catch (e) { crypto.randomUUID = uuidV4; }
      }
    } catch (e) {}
  })();
  var app = ${JSON.stringify(payload)};
  if (!app || typeof app !== "object") return;
  try {
    if (typeof app.theme === "string" && app.theme) {
      localStorage.setItem("hana-theme", app.theme);
    }
    if (typeof app.appIcon === "string" && app.appIcon) {
      localStorage.setItem("hana-app-icon", app.appIcon);
    }
    if (typeof app.readingFontId === "string" && app.readingFontId) {
      localStorage.setItem("hana-reading-font", app.readingFontId);
      localStorage.setItem("hana-font-serif", app.readingFontId === "sans" ? "0" : "1");
    } else if (typeof app.serif === "boolean") {
      localStorage.setItem("hana-font-serif", app.serif ? "1" : "0");
    }
    if (typeof app.paperTextureStyle === "string" && app.paperTextureStyle) {
      localStorage.setItem("hana-paper-texture-style", app.paperTextureStyle);
      localStorage.setItem("hana-paper-texture", app.paperTextureStyle === "none" ? "0" : "1");
    }
    if (typeof app.paperTextureStrength === "number") {
      localStorage.setItem("hana-paper-texture-strength", String(app.paperTextureStrength));
    }
    if (typeof app.previewPaperTextureStyle === "string" && app.previewPaperTextureStyle) {
      localStorage.setItem("hana-preview-paper-texture-style", app.previewPaperTextureStyle);
    }
    if (typeof app.previewPaperTextureStrength === "number") {
      localStorage.setItem("hana-preview-paper-texture-strength", String(app.previewPaperTextureStrength));
    }
    if (typeof app.contentContrast === "number") {
      localStorage.setItem("hana-content-contrast", String(app.contentContrast));
    }
    if (typeof app.reduceCardButtons === "boolean") {
      localStorage.setItem("hana-reduce-card-buttons", app.reduceCardButtons ? "1" : "0");
    }
    if (typeof app.showCardTitles === "boolean") {
      localStorage.setItem("hana-show-card-titles", app.showCardTitles ? "1" : "0");
    }
    if (typeof app.primaryAgentHeader === "boolean") {
      localStorage.setItem("hana-primary-agent-header", app.primaryAgentHeader ? "1" : "0");
    }
  } catch (e) {}
})();\n`;
}

function buildLiveLoginHtml(redirectTarget = "/live/") {
  const isLite = redirectTarget === "/lite/";
  const altHref = isLite ? "/live/" : "/lite/";
  const altText = isLite ? "切换至新版界面 →" : "切换至极简视图（低带宽推荐）→";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="Hanako">
  <title>Hanako</title>
  <link rel="icon" type="image/png" href="/mobile/icon.png">
  <link rel="apple-touch-icon" href="/mobile/icon.png">
  <style>
    :root { --bg:#f7f1e7; --bg-card:#fbf7ee; --text:#2a2622; --text-muted:#6a6157; --border:#d8cfbe; --accent:#537d96; --on-accent:#ffffff; --danger:#9b3b2c; --green:#4a6b4a; --overlay-subtle:rgba(128,118,105,.10); --shadow:rgba(0,0,0,.08); }
  </style>
  <link rel="stylesheet" href="/_lan/host-theme.css">
  <style>
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    html, body { margin:0; padding:0; min-height:100dvh; background:var(--bg); color:var(--text); font-family:var(--font-ui, -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif); display:flex; align-items:center; justify-content:center; padding:16px; }
    .card { width:min(94vw,390px); background:var(--bg-card); border:1px solid var(--border); border-radius:16px; padding:24px 20px; box-shadow:0 12px 32px var(--shadow); }
    .head { text-align:center; margin-bottom:18px; }
    .head img { width:56px; height:56px; border-radius:14px; margin-bottom:8px; }
    .head h1 { margin:0; font-size:21px; font-weight:600; color:var(--text); letter-spacing:.01em; }
    .head p { margin:5px 0 0; font-size:12.5px; color:var(--text-muted); }
    .tabs { display:grid; grid-template-columns:1fr 1fr; gap:4px; background:var(--overlay-subtle); padding:3px; border-radius:10px; margin-bottom:14px; }
    .tab { border:none; background:transparent; color:var(--text-muted); padding:7px; border-radius:8px; font-size:13px; font-weight:500; cursor:pointer; }
    .tab.active { background:var(--bg-card); color:var(--text); box-shadow:0 1px 2px var(--shadow); }
    .field { display:flex; flex-direction:column; gap:5px; margin-bottom:10px; }
    .field span { font-size:12px; color:var(--text-muted); }
    .field input { width:100%; padding:10px 12px; border:1px solid var(--border); border-radius:10px; background:var(--field-bg, var(--bg)); color:var(--text); font-size:15px; outline:none; }
    .field input:focus { border-color:var(--accent); }
    .code-input { text-align:center; font-size:20px !important; letter-spacing:.28em; font-weight:600; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
    .btn { width:100%; padding:11px; border:none; border-radius:10px; background:var(--accent); color:var(--on-accent, #fff); font-size:14.5px; font-weight:600; cursor:pointer; }
    .btn:disabled { opacity:.5; cursor:not-allowed; }
    .btn-soft { background:var(--overlay-subtle); color:var(--text); border:1px solid var(--border); font-weight:500; }
    .divider { display:flex; align-items:center; gap:10px; margin:14px 0; color:var(--text-muted); font-size:11.5px; }
    .divider::before, .divider::after { content:""; flex:1; height:1px; background:var(--border); opacity:.6; }
    .wait-box { padding:14px 12px; border-radius:12px; border:1px solid var(--border); background:var(--overlay-subtle); text-align:center; margin-bottom:10px; }
    .wait-code { font-size:28px; font-weight:700; letter-spacing:.22em; color:var(--accent); font-family:ui-monospace,SFMono-Regular,Menlo,monospace; margin:6px 0; }
    .wait-hint { font-size:12px; color:var(--text-muted); line-height:1.5; }
    .err { margin:8px 0 10px; padding:8px 10px; border-radius:8px; background:rgba(199,112,112,.14); color:var(--danger); font-size:12.5px; line-height:1.45; }
    .tip { margin-top:10px; text-align:center; font-size:11.5px; color:var(--text-muted); }
    .foot { margin-top:14px; text-align:center; font-size:12.5px; }
    .foot a { color:var(--text-muted); text-decoration:none; }
    .foot a:hover { color:var(--accent); }
    .sub-tabs { display:flex; gap:12px; margin-bottom:10px; font-size:12px; }
    .sub-tab { border:none; background:none; padding:0; color:var(--text-muted); cursor:pointer; }
    .sub-tab.active { color:var(--accent); font-weight:600; }
  </style>
</head>
<body>
  <div class="card">
    <div class="head">
      <img src="/mobile/icon.png" alt="Hanako">
      <h1>Hanako</h1>
      <p>局域网安全验证 · 验证一次后本设备免重复登录</p>
    </div>

    <div class="tabs">
      <button type="button" class="tab active" id="t-quick">快捷验证</button>
      <button type="button" class="tab" id="t-alt">密码 / 密钥</button>
    </div>

    <div class="err" id="err" hidden></div>

    <!-- 快捷验证：电脑一键允许 + 6 位配对码 -->
    <div id="p-quick">
      <div id="approve-idle">
        <button type="button" class="btn" id="btn-req-approve">请求电脑端允许连接</button>
      </div>
      <div class="wait-box" id="approve-wait" hidden>
        <div class="wait-hint">请在电脑端「局域网访问」卡片中核对并点击允许</div>
        <div class="wait-code" id="verify-code">----</div>
        <div class="wait-hint" id="wait-status">等待电脑端确认…</div>
        <button type="button" class="btn btn-soft" id="btn-cancel-approve" style="margin-top:10px;padding:7px;font-size:12.5px;">取消请求</button>
      </div>

      <div class="divider">或输入电脑端 6 位配对码</div>
      <form id="f-code">
        <label class="field">
          <input id="pair-code" class="code-input" type="text" inputmode="numeric" maxlength="7" placeholder="000 000" autocomplete="one-time-code">
        </label>
        <button type="submit" class="btn btn-soft" id="sub-code">使用配对码进入</button>
      </form>
    </div>

    <!-- 备用：账号密码或高级密钥 -->
    <div id="p-alt" hidden>
      <div class="sub-tabs">
        <button type="button" class="sub-tab active" id="st-pwd">账号密码</button>
        <button type="button" class="sub-tab" id="st-key">访问密钥</button>
      </div>
      <form id="f-alt">
        <div id="sp-pwd">
          <label class="field"><span>用户名</span><input id="usr" type="text" value="hana" autocomplete="username"></label>
          <label class="field"><span>密码</span><input id="pwd" type="password" placeholder="输入局域网密码" autocomplete="current-password"></label>
        </div>
        <div id="sp-key" hidden>
          <label class="field"><span>访问密钥</span><input id="sec" type="password" placeholder="粘贴 hana_lan_..." autocomplete="off"></label>
        </div>
        <button type="submit" class="btn" id="sub-alt">验证并进入</button>
      </form>
    </div>

    <div class="foot"><a href="${altHref}">${altText}</a></div>
  </div>
  <script>
    var REDIRECT_TARGET=${JSON.stringify(redirectTarget)};
    var altMode="pwd", pollTimer=null, reqId=null, reqClaim=null;
    var err=document.getElementById("err");
    function showErr(m){err.textContent=m||"验证失败";err.hidden=!m;}
    if (location.search.indexOf("pair_err=expired")!==-1) {
      showErr("该一次性扫码配对已过期或已被使用，请在电脑端重新生成，或直接点击下方「请求电脑端允许连接」。");
    }
    var tQuick=document.getElementById("t-quick"), tAlt=document.getElementById("t-alt");
    var pQuick=document.getElementById("p-quick"), pAlt=document.getElementById("p-alt");
    tQuick.onclick=function(){tQuick.classList.add("active");tAlt.classList.remove("active");pQuick.hidden=false;pAlt.hidden=true;showErr("");};
    tAlt.onclick=function(){tAlt.classList.add("active");tQuick.classList.remove("active");pAlt.hidden=false;pQuick.hidden=true;showErr("");};

    var stPwd=document.getElementById("st-pwd"), stKey=document.getElementById("st-key");
    var spPwd=document.getElementById("sp-pwd"), spKey=document.getElementById("sp-key");
    stPwd.onclick=function(){altMode="pwd";stPwd.classList.add("active");stKey.classList.remove("active");spPwd.hidden=false;spKey.hidden=true;showErr("");};
    stKey.onclick=function(){altMode="key";stKey.classList.add("active");stPwd.classList.remove("active");spKey.hidden=false;spPwd.hidden=true;showErr("");};

    var approveIdle=document.getElementById("approve-idle"), approveWait=document.getElementById("approve-wait");
    var btnReq=document.getElementById("btn-req-approve"), btnCancel=document.getElementById("btn-cancel-approve");
    var codeEl=document.getElementById("verify-code"), waitStatus=document.getElementById("wait-status");
    function stopPoll(){if(pollTimer){clearInterval(pollTimer);pollTimer=null;} reqId=null; reqClaim=null; approveWait.hidden=true; approveIdle.hidden=false; btnReq.disabled=false;}
    btnCancel.onclick=stopPoll;
    btnReq.onclick=function(){
      showErr(""); btnReq.disabled=true;
      fetch("/api/web-auth/pair-request",{method:"POST",headers:{"content-type":"application/json"},credentials:"same-origin",body:"{}"})
        .then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error||"请求失败");return d;});})
        .then(function(d){
          reqId=d.id; reqClaim=d.claimSecret;
          codeEl.textContent=d.verifyCode;
          waitStatus.textContent="等待电脑端确认（2 分钟内有效）…";
          approveIdle.hidden=true; approveWait.hidden=false;
          pollTimer=setInterval(function(){
            if(!reqId)return;
            fetch("/api/web-auth/pair-request/"+encodeURIComponent(reqId)+"?claim="+encodeURIComponent(reqClaim),{credentials:"same-origin"})
              .then(function(r){return r.json();})
              .then(function(st){
                if(st.status==="approved"){stopPoll();location.replace(REDIRECT_TARGET);}
                else if(st.status==="rejected"){stopPoll();showErr("电脑端已拒绝此次连接请求");}
                else if(st.status==="expired"){stopPoll();showErr("连接请求已超时，请重新发起");}
              }).catch(function(){});
          },1200);
        })
        .catch(function(ex){btnReq.disabled=false;showErr(ex.message||"请求失败");});
    };

    document.getElementById("f-code").onsubmit=function(e){
      e.preventDefault(); showErr("");
      var sub=document.getElementById("sub-code"); sub.disabled=true;
      var val=document.getElementById("pair-code").value.replace(/\\s+/g,"");
      fetch("/api/web-auth/pair-code-login",{method:"POST",headers:{"content-type":"application/json"},credentials:"same-origin",body:JSON.stringify({code:val})})
        .then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error||"配对码无效或已过期");location.replace(REDIRECT_TARGET);});})
        .catch(function(ex){showErr(ex.message||"配对失败");sub.disabled=false;});
    };

    document.getElementById("f-alt").onsubmit=function(e){
      e.preventDefault(); showErr("");
      var sub=document.getElementById("sub-alt"); sub.disabled=true;
      var payload=altMode==="key"?{credential:document.getElementById("sec").value.trim()}:{username:document.getElementById("usr").value.trim(),password:document.getElementById("pwd").value};
      fetch("/api/web-auth/login",{method:"POST",headers:{"content-type":"application/json"},credentials:"same-origin",body:JSON.stringify(payload)})
        .then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error||"验证失败");location.replace(REDIRECT_TARGET);});})
        .catch(function(ex){showErr(ex.message||"验证失败");sub.disabled=false;});
    };
  </script>
</body>
</html>`;
}

async function serveLiveLanClient(req, res, subPath) {
  const live = resolveLiveRenderer();
  if (!live) {
    res.writeHead(302, { Location: "/lite/" });
    res.end();
    return;
  }

  // 入口 index.html：先验登录态，未登录显示登录门页；已登录注入外观预同步、同源桥接脚本与移动适配样式
  if (!subPath || subPath === "index.html") {
    const auth = authenticateRequestWithMeta(req);
    if (!auth) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(buildLiveLoginHtml("/live/"));
      return;
    }

    const hostAppearance = await fetchHostAppearance();
    const builtInSlug = resolveHostBuiltInThemeSlug(hostAppearance?.theme, live);
    const isDarkHint = /midnight|dark|deep|night/i.test(String(builtInSlug || hostAppearance?.theme || ""));
    const initialThemeColor = isDarkHint ? "#383E43" : "#F8F4ED";
    const initialStatusBar = isDarkHint ? "black-translucent" : "default";

    let html = fs.readFileSync(path.join(live.dir, "index.html"), "utf8");
    const injectHeadTop = [
      `<meta name="apple-mobile-web-app-capable" content="yes">`,
      `<meta name="mobile-web-app-capable" content="yes">`,
      `<meta name="apple-mobile-web-app-status-bar-style" id="hana-meta-status-bar" content="${initialStatusBar}">`,
      `<meta name="theme-color" id="hana-meta-theme-color" content="${initialThemeColor}">`,
      `<meta name="apple-mobile-web-app-title" content="Hanako">`,
      `<link rel="manifest" href="/_lan/live-manifest.webmanifest">`,
      `<link rel="icon" type="image/png" href="/mobile/icon.png">`,
      `<link rel="apple-touch-icon" href="/mobile/icon.png">`,
      `<script src="/_lan/server-appearance.js"></script>`,
      `<script src="/_lan/live-bridge.js?v=2.4.1"></script>`,
    ].join("\n    ");
    // 移动端适配样式与切换胶囊必须注入在 </head> 最末尾（排在官方 styles.css 与全部组件 CSS 之后），
    // 确保 :root 响应式变量与窄屏覆写规则在 CSS 层叠中 100% 生效
    const injectHeadEnd = [
      `<link rel="stylesheet" href="/_lan/live-mobile.css?v=2.4.1c">`,
      `<link rel="stylesheet" href="/_lan/lan-switcher.css">`,
      `<script src="/_lan/lan-switcher.js" defer></script>`,
    ].join("\n    ");
    if (builtInSlug) {
      html = html.replace(/<html(\s+[^>]*)?>/i, (m) => (
        /data-theme=/i.test(m) ? m : m.replace(/>$/, ` data-theme="${builtInSlug}">`)
      ));
      html = html.replace(/href="themes\/warm-paper\.css"/i, `href="themes/${builtInSlug}.css"`);
    }
    // 将 ./assets/ 挂载到带版本号的虚拟前缀 ./v222/assets/，自动绕开旧版手机浏览器的 immutable 缓存，
    // 确保 ThinkingBloom 等 LAN origin 补丁与 gzip 压缩立即生效，无需用户手动清缓存
    html = html.replace(/(src|href)="\.\/assets\//gi, `$1="./${LIVE_ASSET_REV}/assets/`);
    html = html.replace(
      /<meta\s+name="viewport"[^>]*>/i,
      '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">',
    );
    html = html.replace(/<head>/i, `<head>\n    ${injectHeadTop}`);
    html = html.replace(/<\/head>/i, `    ${injectHeadEnd}\n</head>`);
    const headers = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    };
    if (auth.renewedCookie) headers["Set-Cookie"] = auth.renewedCookie;
    res.writeHead(200, headers);
    res.end(html);
    return;
  }

  // 兼容带虚拟缓存版本号的前缀（如 v222/assets/... -> assets/...）
  const normalizedSub = subPath.replace(/^v[0-9a-z.-]+\//i, "");

  // 动态放宽局域网同源下的 connection-csp.js（允许当前局域网 origin 的 ws:/wss: 连接与同源/卡片 iframe）
  if (normalizedSub === "modules/connection-csp.js") {
    const cspScript = `(function () {
  var content = [
    "default-src 'self'",
    "connect-src 'self' ws: wss: http: https:",
    "img-src 'self' data: blob: http: https:",
    "media-src 'self' data: blob: http: https:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "font-src 'self' data:",
    "frame-src 'self' blob: data: http: https:"
  ].join("; ");
  document.write('<meta http-equiv="Content-Security-Policy" content="' + content.replace(/"/g, "&quot;") + '">');
})();`;
    res.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    res.end(cspScript);
    return;
  }

  const filePath = safeResolveFileIn(live.dir, normalizedSub);
  if (!filePath) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const isHashedAsset = normalizedSub.startsWith("assets/") && /-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i.test(normalizedSub);
  streamStaticFile(
    req,
    res,
    filePath,
    isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
    { patchLiveJs: normalizedSub.startsWith("assets/") && normalizedSub.endsWith(".js") },
  );
}

async function serveLiteClient(req, res, subPath) {
  // 兼容旧版图标路径（/mobile/icon.png 与 /lite/icon.png）
  if (subPath === "icon.png" && fs.existsSync(ICON_FILE)) {
    streamStaticFile(req, res, ICON_FILE, "public, max-age=86400");
    return;
  }

  if (!fs.existsSync(path.join(LITE_DIR, "index.html"))) {
    res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>Hanako 极简视图资源未就绪</h1><p>缺少 lite-dist/index.html。</p>");
    return;
  }

  // 入口 index.html：先验登录态，未登录显示统一安全验证页，验证后直接返回 /lite/
  if (!subPath || subPath === "index.html" || subPath === "mobile.html") {
    const auth = authenticateRequestWithMeta(req);
    if (!auth) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(buildLiveLoginHtml("/lite/"));
      return;
    }
    const html = fs.readFileSync(path.join(LITE_DIR, "index.html"), "utf8");
    const headers = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    };
    if (auth.renewedCookie) headers["Set-Cookie"] = auth.renewedCookie;
    res.writeHead(200, headers);
    res.end(html);
    return;
  }

  const filePath = safeResolveFileIn(LITE_DIR, subPath);
  if (!filePath) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  streamStaticFile(req, res, filePath, "no-cache");
}

function fetchUpstreamPostJson(info, apiPath, bodyObj = {}) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(bodyObj || {}), "utf8");
    const req = http.request({
      hostname: "127.0.0.1",
      port: info.port,
      path: apiPath,
      method: "POST",
      agent: upstreamAgent,
      headers: {
        Authorization: `Bearer ${info.token || ""}`,
        "Content-Type": "application/json",
        "Content-Length": String(payload.length),
        Accept: "application/json",
      },
      timeout: 8000,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* ignore */ }
        resolve({ status: res.statusCode || 500, json, text });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("upstream_timeout")));
    req.end(payload);
  });
}

// 为极简视图提取纯文字版自带「日报」内容（仅 ~1.5KB JSON，零大图、零 128KB HTML）
async function fetchFeedLiteArticle(itemId) {
  const info = readHanaServerInfo();
  if (!info) return { status: 503, data: { error: "hana_server_unavailable" } };
  const minted = await fetchUpstreamPostJson(info, `/api/feed/items/${encodeURIComponent(itemId)}/card`, {});
  if (minted.status !== 200 || !minted.json?.documentPath) {
    return { status: minted.status || 502, data: minted.json || { error: "feed_card_unavailable" } };
  }
  const docRes = await fetchUpstreamText(info, minted.json.documentPath, "text/html");
  if (docRes.status !== 200 || !docRes.text) {
    return { status: docRes.status || 502, data: { error: "feed_document_unavailable" } };
  }
  const m = docRes.text.match(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) {
    return { status: 200, data: { cardId: minted.json.cardId || "", title: "", line: "", body: [], facts: [], asks: [], sourceNote: "" } };
  }
  try {
    const snap = JSON.parse(m[1]);
    // 兼容多种自带日报卡片模板（叙事卡 line/body/facts 与清单/速览卡 lead/metrics/items/done）
    const line = typeof snap.line === "string" && snap.line.trim()
      ? snap.line.trim()
      : (typeof snap.lead === "string" ? snap.lead.trim() : "");
    const body = [];
    if (Array.isArray(snap.body)) {
      for (const p of snap.body) {
        if (typeof p === "string" && p.trim()) body.push(p.trim());
      }
    }
    if (Array.isArray(snap.items)) {
      for (const it of snap.items) {
        if (!it || typeof it !== "object") continue;
        const head = typeof it.title === "string" ? it.title.trim() : "";
        const detail = typeof it.detail === "string" ? it.detail.trim() : (typeof it.text === "string" ? it.text.trim() : "");
        const basis = typeof it.basis === "string" && it.basis.trim() ? `（来源：${it.basis.trim()}）` : "";
        const combined = head && detail ? `${head}：${detail}${basis}` : (detail || head);
        if (combined) body.push(combined);
      }
    }
    if (typeof snap.done === "string" && snap.done.trim()) {
      body.push(snap.done.trim());
    }
    const facts = [];
    if (Array.isArray(snap.facts)) {
      for (const f of snap.facts) {
        if (f && typeof f.k === "string" && typeof f.v === "string") facts.push({ k: f.k, v: f.v });
      }
    }
    if (Array.isArray(snap.metrics)) {
      for (const mt of snap.metrics) {
        if (mt && (mt.value != null || mt.label)) {
          facts.push({
            k: String(mt.label || mt.unit || "要点"),
            v: `${mt.value ?? ""}${mt.unit && mt.label ? mt.unit : (!mt.label && mt.unit ? ` ${mt.unit}` : "")}`.trim(),
          });
        }
      }
    }
    return {
      status: 200,
      data: {
        cardId: minted.json.cardId || "",
        eyebrow: typeof snap.eyebrow === "string" ? snap.eyebrow : "",
        title: typeof snap.title === "string" ? snap.title : "",
        line,
        body,
        facts,
        sourceNote: typeof snap.sourceNote === "string" ? snap.sourceNote : "",
        asks: Array.isArray(snap.asks) ? snap.asks.filter((x) => typeof x === "string") : [],
        imageCaption: snap.image && typeof snap.image.alt === "string" ? snap.image.alt : "",
      },
    };
  } catch {
    return { status: 200, data: { cardId: minted.json.cardId || "", title: "", line: "", body: [], facts: [], asks: [], sourceNote: "" } };
  }
}

// ── HTTP 工具 ──
function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

function fetchUpstreamJson(info, apiPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port: info.port,
      path: apiPath,
      method: "GET",
      agent: upstreamAgent,
      headers: {
        Authorization: `Bearer ${info.token || ""}`,
        Accept: "application/json",
      },
      timeout: 8000,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch { /* ignore */ }
        resolve({ status: res.statusCode || 500, json, text });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("upstream_timeout"));
    });
    req.end();
  });
}

// 识别 Hana v2 App / Plugin / 内置日报与交互卡片沙箱 iframe 的自鉴权请求：
// 沙箱 iframe 为不透明源（Origin: null，且 sandbox="allow-scripts" 或 credentials: omit），
// 不会携带 hana_lan_session Cookie，而是自带 Hana Server 签名凭据（_surface / X-Hana-App-Surface-Session /
// appIframeTicket / 卡片路径签名 /api/cards/<id>/t/<signedToken>/ / cardTicket）。
// 这些请求透传时必须设置 injectHostAuth: false，由本机 Hana Server 原生校验签名，伪造凭据仍会返回 401/403。
function isSelfAuthenticatedAppRequest(req, pathname, parsedUrl) {
  // A. 内置日报（Feed）与交互卡片沙箱 iframe（/api/cards/* 与 /api/card-host/*）
  if (pathname.startsWith("/api/cards/") || pathname.startsWith("/api/card-host/")) {
    if (req.method === "OPTIONS") return true;
    if (req.method === "GET" || req.method === "HEAD") {
      // 签名卡片包文档及其相对子资源（如日报配图 /api/cards/feed-.../t/<token>/assets/...）
      if (/^\/api\/cards\/[^/]+\/t\/[^/]+(?:\/|$)/.test(pathname)) return true;
      // 带一次性签名 cardTicket 的卡片文档
      if (/^\/api\/cards\/[^/]+(?:\/.*)?$/.test(pathname) && parsedUrl.searchParams.get("cardTicket")) {
        return true;
      }
    }
    return false;
  }

  // B. Hana v2 App / Plugin 沙箱 iframe（/api/apps/* 与 /api/plugins/*）
  if (!pathname.startsWith("/api/apps/") && !pathname.startsWith("/api/plugins/")) return false;
  // 1. 沙箱 iframe 的 CORS 预检请求（OPTIONS 从不携带 Cookie）
  if (req.method === "OPTIONS") return true;
  // 2. 公开只读宿主主题样式表（App iframe 内的 theme.js 通过它同步主题）
  if (pathname === "/api/apps/theme.css" && (req.method === "GET" || req.method === "HEAD")) return true;
  // 3. 签名隔离的 App UI 静态资源路径与运行时路径（/_surface/<signedToken>/...）
  if (/^\/api\/apps\/[^/]+\/ui\/_surface\/[^/]+\//.test(pathname)) return true;
  if (/^\/api\/apps\/[^/]+\/routes\/_runtime\/[^/]+\/_surface\/[^/]+\//.test(pathname)) return true;
  // 4. App 卸载时释放 surface session（由 Hana Server 校验 body.token）
  if (/^\/api\/apps\/[^/]+\/ui-sessions\/release$/.test(pathname) && req.method === "POST") return true;
  // 5. 携带签名 Surface Session / Iframe Ticket 凭据的 App/Plugin 请求
  if (typeof req.headers["x-hana-app-surface-session"] === "string" && req.headers["x-hana-app-surface-session"].trim()) {
    return true;
  }
  for (const key of ["appSurfaceSession", "appIframeTicket", "pluginIframeTicket", "pluginSurfaceSession"]) {
    if (parsedUrl.searchParams.get(key)) return true;
  }
  return false;
}

function rewriteUpstreamOriginInHeaderValue(val, upstreamPort, publicOrigin) {
  if (!publicOrigin || !upstreamPort) return val;
  const re = new RegExp(`https?:\\/\\/(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):${upstreamPort}(?=[/\\s;,"']|$)`, "gi");
  if (Array.isArray(val)) return val.map((item) => String(item).replace(re, publicOrigin));
  return typeof val === "string" ? val.replace(re, publicOrigin) : val;
}

function proxyToUpstream(req, res, targetPath, { retryOnAuth = true, injectHostAuth = true, forwardOrigin = false } = {}) {
  const info = readHanaServerInfo();
  if (!info) {
    sendJson(res, 503, { error: "hana_server_unavailable", message: "未检测到正在运行的 Hana 桌面服务" });
    return;
  }

  const reqOrigin = req.headers.origin;
  const reqAllowHeaders = req.headers["access-control-request-headers"];
  const clientHost = req.headers.host;
  const clientProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https" ? "https" : "http";
  const publicOrigin = clientHost ? `${clientProto}://${clientHost}` : "";
  const headers = { ...req.headers };
  delete headers.cookie;
  delete headers.host;
  if (!forwardOrigin) delete headers.origin;
  delete headers.referer;
  delete headers["x-hana-lan-client"];
  headers.host = `127.0.0.1:${info.port}`;
  if (injectHostAuth) {
    if (info.token) headers.authorization = `Bearer ${info.token}`;
  } else {
    delete headers.authorization;
  }

  const upstreamReq = http.request({
    hostname: "127.0.0.1",
    port: info.port,
    path: targetPath,
    method: req.method,
    agent: upstreamAgent,
    headers,
  }, (upstreamRes) => {
    if (injectHostAuth && retryOnAuth && (upstreamRes.statusCode === 401 || upstreamRes.statusCode === 403)) {
      upstreamRes.resume();
      const fresh = readHanaServerInfo(true);
      if (fresh && (fresh.port !== info.port || fresh.token !== info.token)) {
        proxyToUpstream(req, res, targetPath, { retryOnAuth: false, injectHostAuth, forwardOrigin });
        return;
      }
    }
    const respHeaders = { ...upstreamRes.headers };
    delete respHeaders["set-cookie"];
    // 将上游响应头（尤其是内置日报/交互卡片的 Content-Security-Policy 与 X-Hana-Card-Csp）中的
    // http://127.0.0.1:<port> 重写为当前局域网访问源，避免手机端加载卡片内配图/样式/脚本时被 CSP 拦截
    if (publicOrigin) {
      for (const hName of ["content-security-policy", "content-security-policy-report-only", "x-hana-card-csp", "location"]) {
        if (respHeaders[hName]) {
          respHeaders[hName] = rewriteUpstreamOriginInHeaderValue(respHeaders[hName], info.port, publicOrigin);
        }
      }
    }
    // 沙箱 iframe（Origin: null）跨域回源时补齐允许头，确保 X-Hana-App-Surface-Session 预检与读取顺畅通过
    if (forwardOrigin && reqOrigin) {
      if (!respHeaders["access-control-allow-origin"]) {
        respHeaders["access-control-allow-origin"] = reqOrigin;
      }
      if (req.method === "OPTIONS" && reqAllowHeaders) {
        const existing = String(respHeaders["access-control-allow-headers"] || "");
        const merged = new Set(
          [...existing.split(","), ...String(reqAllowHeaders).split(",")]
            .map((v) => v.trim())
            .filter(Boolean),
        );
        respHeaders["access-control-allow-headers"] = Array.from(merged).join(", ");
      }
    }
    res.writeHead(upstreamRes.statusCode || 502, respHeaders);
    upstreamRes.pipe(res);
  });

  upstreamReq.on("error", (err) => {
    if (retryOnAuth && err.code === "ECONNREFUSED") {
      const fresh = readHanaServerInfo(true);
      if (fresh && fresh.port !== info.port) {
        proxyToUpstream(req, res, targetPath, { retryOnAuth: false, injectHostAuth, forwardOrigin });
        return;
      }
    }
    if (!res.headersSent) {
      sendJson(res, 502, { error: "upstream_error", message: err.message });
    } else {
      res.end();
    }
  });

  req.pipe(upstreamReq);
}

// ── 局域网 HTTP + WebSocket 服务器 ──
let lanServer = null;
let lanListening = false;
let lanActualPort = null;
let lanError = null;
let activeWsCount = 0;
const activeLanSockets = new Set();

function buildSessionCookie(token, maxAgeSec, isSecure = false) {
  const expires = maxAgeSec > 0
    ? new Date(Date.now() + maxAgeSec * 1000).toUTCString()
    : "Thu, 01 Jan 1970 00:00:00 GMT";
  const secureFlag = isSecure ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=${maxAgeSec}; Expires=${expires}`;
}

async function handleLanRequest(req, res) {
  const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = parsedUrl.pathname;
  const httpsReq = isHttpsRequest(req);

  // 0. 一次性扫码自动配对入口（GET /pair?token=...&target=live|lite|mobile）
  if (pathname === "/pair" && req.method === "GET") {
    const token = parsedUrl.searchParams.get("token") || "";
    const rawTarget = parsedUrl.searchParams.get("target");
    const wantLite = rawTarget === "lite" || rawTarget === "mobile";
    const targetPath = wantLite ? "/lite/" : (resolveLiveRenderer() ? "/live/" : "/lite/");
    const ip = getClientIp(req);
    const netInfo = classifyClientNetwork(ip, req);
    const ua = req.headers["user-agent"] || "";
    const deviceName = detectDeviceName(ua);
    const limit = checkAuthRateLimit(ip);
    if (!limit.allowed) {
      res.writeHead(302, { Location: `${targetPath}?pair_err=expired` });
      res.end();
      return;
    }
    if (!consumePairToken(token)) {
      recordAuthFailure(ip, deviceName, "一次性扫码配对已失效");
      res.writeHead(302, { Location: `${targetPath}?pair_err=expired` });
      res.end();
      return;
    }
    clearAuthFailure(ip);
    const principal = buildPrincipalForTrustedDevice(deviceName);
    const issued = createSessionRecord({
      principal,
      userAgent: ua,
      ip,
      deviceName,
      authMethod: "qr_pair",
      networkScope: netInfo.scope,
      networkLabel: netInfo.label,
    });
    appendAuditLog({ type: "ok", ip, deviceName, detail: `一次性扫码配对成功（${netInfo.label}），已加入信任设备` });
    const modeCookie = `hana_lan_mode=${wantLite ? "lite" : "live"}; Path=/; SameSite=Lax; Max-Age=31536000`;
    res.writeHead(302, {
      Location: targetPath,
      "Set-Cookie": [
        buildSessionCookie(issued.token, Math.floor(SESSION_TTL_MS / 1000), httpsReq),
        modeCookie,
      ],
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }

  // 1. 根路径：优先遵循用户上次切换记住的偏好 Cookie (hana_lan_mode)；
  // 未设置偏好时：远程专网默认进入低带宽秒开的 /lite/（极简视图），局域网默认进入完整 /live/（新版界面）
  if (pathname === "/" || pathname === "") {
    const cookies = parseCookies(req.headers.cookie);
    const pref = cookies.hana_lan_mode;
    const hasLive = !!resolveLiveRenderer();
    let target;
    if (pref === "lite" || pref === "mobile") {
      target = "/lite/";
    } else if (pref === "live") {
      target = hasLive ? "/live/" : "/lite/";
    } else {
      const netInfo = classifyClientNetwork(getClientIp(req), req);
      target = netInfo.scope === "remote" ? "/lite/" : (hasLive ? "/live/" : "/lite/");
    }
    res.writeHead(302, { Location: target });
    res.end();
    return;
  }

  // 1a. 极简视图专用纯文字版自带「日报」提取接口（仅返回 ~1.5KB JSON，零大图、零重型 HTML）
  if (pathname.startsWith("/_lan/feed-lite/") && req.method === "GET") {
    const principal = authenticateRequest(req);
    if (!principal) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    const itemId = decodeURIComponent(pathname.slice("/_lan/feed-lite/".length)).trim();
    if (!itemId) {
      sendJson(res, 400, { error: "missing_item_id" });
      return;
    }
    try {
      const result = await fetchFeedLiteArticle(itemId);
      sendJson(res, result.status, result.data);
    } catch (err) {
      sendJson(res, 502, { error: "feed_lite_failed", message: err.message });
    }
    return;
  }

  // 1a-2. 极简视图文档/代码附件安全上传接口（仅已鉴权设备可调用，最大 12 MB，落盘于插件私有 uploads 目录并尝试同步到 Hanako）
  if (pathname === "/_lan/upload-file" && req.method === "POST") {
    const principal = authenticateRequest(req);
    if (!principal) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    try {
      const body = await readJsonBody(req, 18 * 1024 * 1024);
      const rawName = path.basename(String(body?.name || "attachment.bin")).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "attachment.bin";
      const safeName = rawName.slice(0, 120);
      const b64 = typeof body?.dataBase64 === "string" ? body.dataBase64 : "";
      if (!b64) {
        sendJson(res, 400, { error: "empty_file" });
        return;
      }
      const buf = Buffer.from(b64, "base64");
      if (buf.length === 0 || buf.length > 12 * 1024 * 1024) {
        sendJson(res, 413, { error: "file_too_large", message: "单个文件不能超过 12 MB" });
        return;
      }
      const uploadDir = path.join(DATA_DIR, "uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      // 自动清理超过 30 个的历史上传文件，避免长期占用磁盘
      try {
        const existing = fs.readdirSync(uploadDir)
          .map((f) => {
            const fp = path.join(uploadDir, f);
            try { return { fp, mtime: fs.statSync(fp).mtimeMs }; } catch { return null; }
          })
          .filter(Boolean)
          .sort((a, b) => b.mtime - a.mtime);
        for (const old of existing.slice(30)) {
          try { fs.unlinkSync(old.fp); } catch { /* ignore */ }
        }
      } catch { /* ignore */ }

      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const savedPath = path.join(uploadDir, `${stamp}-${safeName}`);
      fs.writeFileSync(savedPath, buf);

      let finalPath = savedPath;
      const info = readHanaServerInfo();
      if (info) {
        try {
          const upRes = await fetchUpstreamPostJson(info, "/api/upload", {
            paths: [savedPath],
            ...(typeof body?.sessionPath === "string" && body.sessionPath ? { sessionPath: body.sessionPath } : {}),
          });
          const dest = upRes?.json?.uploads?.[0]?.dest;
          if (typeof dest === "string" && dest) {
            finalPath = dest;
          }
        } catch { /* 回退直接使用本地已落盘路径 */ }
      }
      sendJson(res, 200, {
        ok: true,
        name: safeName,
        size: buf.length,
        destPath: finalPath,
      });
    } catch (err) {
      sendJson(res, err.message === "body_too_large" ? 413 : 400, {
        error: "upload_failed",
        message: err.message === "body_too_large" ? "文件过大（上限 12 MB）" : err.message,
      });
    }
    return;
  }

  // 1a-3. 强制附件下载代理（强制 Content-Disposition: attachment，防止 iOS Safari / PWA 点保存原图时跳离当前页卡死）
  if (pathname === "/_lan/download" && req.method === "GET") {
    const principal = authenticateRequest(req);
    if (!principal) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    const rawTarget = String(parsedUrl.searchParams.get("path") || "").trim();
    if (!rawTarget.startsWith("/api/") || rawTarget.includes("..") || rawTarget.includes("://")) {
      sendJson(res, 400, { error: "invalid_download_path" });
      return;
    }
    const rawName = path.basename(String(parsedUrl.searchParams.get("name") || "hanako-image.png"))
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .trim() || "hanako-image.png";
    const asciiName = rawName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "_") || "hanako-image.png";
    const info = readHanaServerInfo();
    if (!info) {
      sendJson(res, 503, { error: "hana_server_unavailable" });
      return;
    }
    const upReq = http.request({
      hostname: "127.0.0.1",
      port: info.port,
      path: rawTarget,
      method: "GET",
      agent: upstreamAgent,
      headers: {
        Authorization: `Bearer ${info.token || ""}`,
      },
    }, (upRes) => {
      const ct = upRes.headers["content-type"] || "application/octet-stream";
      const outHeaders = {
        "Content-Type": ct,
        "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(rawName)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      };
      if (upRes.headers["content-length"]) {
        outHeaders["Content-Length"] = upRes.headers["content-length"];
      }
      res.writeHead(upRes.statusCode || 200, outHeaders);
      upRes.pipe(res);
    });
    upReq.on("error", (err) => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: "download_proxy_failed", message: err.message });
      }
    });
    upReq.end();
    return;
  }

  // 1b. 网关注入的桥接脚本、适配样式、外观预同步与双向模式切换组件
  if (pathname === "/_lan/server-appearance.js") {
    const appearance = await fetchHostAppearance();
    res.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(buildServerAppearanceScript(appearance));
    return;
  }
  if (pathname === "/_lan/host-theme.css") {
    const appearance = await fetchHostAppearance();
    const css = await fetchHostThemeCss(appearance);
    res.writeHead(200, {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(css || "/* host theme unavailable */\n");
    return;
  }
  if (pathname === "/_lan/live-manifest.webmanifest") {
    const appearance = await fetchHostAppearance();
    const isDark = /midnight|dark|deep|night/i.test(String(appearance?.theme || ""));
    const bg = isDark ? "#383E43" : "#F8F4ED";
    const manifest = {
      name: "Hanako",
      short_name: "Hanako",
      start_url: "/live/",
      scope: "/",
      display: "standalone",
      orientation: "portrait-primary",
      background_color: bg,
      theme_color: bg,
      icons: [
        {
          src: "/mobile/icon.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "any maskable",
        },
      ],
    };
    res.writeHead(200, {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    res.end(JSON.stringify(manifest));
    return;
  }
  if (
    pathname === "/_lan/live-bridge.js" ||
    pathname === "/_lan/live-mobile.css" ||
    pathname === "/_lan/lan-switcher.js" ||
    pathname === "/_lan/lan-switcher.css"
  ) {
    const f = safeResolveFileIn(__dirname, pathname.slice("/_lan/".length));
    if (!f) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    streamStaticFile(req, res, f, "no-cache");
    return;
  }

  // 1c. 本机最新激活版 Hana 新版界面（/live/，自动同步 1.6.60-beta 及后续热更新）
  if (pathname === "/live" || pathname === "/desktop" || pathname === "/desktop/") {
    res.writeHead(302, { Location: `/live/${parsedUrl.search}` });
    res.end();
    return;
  }
  if (pathname === "/live/") {
    await serveLiveLanClient(req, res, "");
    return;
  }
  if (pathname.startsWith("/live/")) {
    await serveLiveLanClient(req, res, pathname.slice("/live/".length));
    return;
  }

  // 2. 极简视图入口（/lite/ 为主入口，/mobile/ 兼容旧书签与图标路径）
  if (pathname === "/lite") {
    res.writeHead(302, { Location: `/lite/${parsedUrl.search}` });
    res.end();
    return;
  }
  if (pathname === "/lite/") {
    await serveLiteClient(req, res, "");
    return;
  }
  if (pathname.startsWith("/lite/")) {
    await serveLiteClient(req, res, pathname.slice("/lite/".length));
    return;
  }
  if (pathname === "/mobile") {
    res.writeHead(302, { Location: `/lite/${parsedUrl.search}` });
    res.end();
    return;
  }
  if (pathname === "/mobile/") {
    await serveLiteClient(req, res, "");
    return;
  }
  if (pathname.startsWith("/mobile/")) {
    await serveLiteClient(req, res, pathname.slice("/mobile/".length));
    return;
  }
  if (pathname.startsWith("/desktop/")) {
    await serveLiveLanClient(req, res, pathname.slice("/desktop/".length));
    return;
  }

  // 2b. 预览 iframe 代理（需已登录）
  if (pathname.startsWith("/preview/")) {
    const principal = authenticateRequest(req);
    if (!principal) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    proxyToUpstream(req, res, parsedUrl.pathname + parsedUrl.search);
    return;
  }

  // 3. 登录、一次性配对码、电脑端审批与持久化信任会话接口
  if (pathname === "/api/web-auth/session" && req.method === "GET") {
    const auth = authenticateRequestWithMeta(req);
    const extra = auth?.renewedCookie ? { "Set-Cookie": auth.renewedCookie } : {};
    sendJson(res, 200, { authenticated: !!auth, principal: auth?.principal || null }, extra);
    return;
  }

  // 3a. 6 位一次性配对码登录
  if (pathname === "/api/web-auth/pair-code-login" && req.method === "POST") {
    const ip = getClientIp(req);
    const ua = req.headers["user-agent"] || "";
    const deviceName = detectDeviceName(ua);
    const limit = checkAuthRateLimit(ip);
    if (!limit.allowed) {
      sendJson(res, 429, { error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后重试` });
      return;
    }
    try {
      const body = await readJsonBody(req);
      if (!consumeSixDigitPairCode(body?.code)) {
        recordAuthFailure(ip, deviceName, "6 位配对码错误或已过期");
        sendJson(res, 403, { error: "配对码无效或已过期，请在电脑端重新生成" });
        return;
      }
      clearAuthFailure(ip);
      const netInfo = classifyClientNetwork(ip, req);
      const principal = buildPrincipalForTrustedDevice(deviceName);
      const issued = createSessionRecord({
        principal,
        userAgent: ua,
        ip,
        deviceName,
        authMethod: "pair_code",
        networkScope: netInfo.scope,
        networkLabel: netInfo.label,
      });
      appendAuditLog({ type: "ok", ip, deviceName, detail: `使用 6 位配对码验证成功（${netInfo.label}）` });
      sendJson(
        res,
        200,
        { ok: true, expiresAt: issued.expiresAt, principal },
        { "Set-Cookie": buildSessionCookie(issued.token, Math.floor(SESSION_TTL_MS / 1000), httpsReq) },
      );
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  // 3b. 发起电脑端审批请求（手机点击“请求电脑端允许连接”）
  if (pathname === "/api/web-auth/pair-request" && req.method === "POST") {
    const ip = getClientIp(req);
    const ua = req.headers["user-agent"] || "";
    const limit = checkAuthRateLimit(ip);
    if (!limit.allowed) {
      sendJson(res, 429, { error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后重试` });
      return;
    }
    const created = createPairRequest({ ip, userAgent: ua });
    appendAuditLog({
      type: "info",
      ip,
      deviceName: created.deviceName,
      detail: `发起连接请求（核对码 ${created.verifyCode}），等待电脑端允许`,
    });
    sendJson(res, 200, {
      ok: true,
      id: created.id,
      verifyCode: created.verifyCode,
      claimSecret: created.claimSecret,
      expiresAt: created.expiresAt,
    });
    return;
  }

  // 3c. 轮询电脑端审批结果并在批准后自动签发持久化信任 Cookie
  if (pathname.startsWith("/api/web-auth/pair-request/") && req.method === "GET") {
    prunePairRequests();
    const id = decodeURIComponent(pathname.slice("/api/web-auth/pair-request/".length));
    const claim = parsedUrl.searchParams.get("claim") || "";
    const rec = pendingPairRequests.get(id);
    if (!rec) {
      sendJson(res, 200, { status: "expired" });
      return;
    }
    const a = Buffer.from(claim);
    const b = Buffer.from(rec.claimSecret);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      sendJson(res, 403, { error: "invalid_claim" });
      return;
    }
    if (rec.status === "pending") {
      sendJson(res, 200, { status: "pending", expiresAt: rec.expiresAt });
      return;
    }
    pendingPairRequests.delete(id);
    if (rec.status === "rejected") {
      sendJson(res, 200, { status: "rejected" });
      return;
    }
    // status === "approved"：签发长期信任 Cookie
    clearAuthFailure(rec.ip);
    const netInfo = classifyClientNetwork(rec.ip, req);
    const principal = buildPrincipalForTrustedDevice(rec.deviceName);
    const issued = createSessionRecord({
      principal,
      userAgent: rec.userAgent,
      ip: rec.ip,
      deviceName: rec.deviceName,
      authMethod: "host_approval",
      networkScope: netInfo.scope,
      networkLabel: netInfo.label,
    });
    sendJson(
      res,
      200,
      { status: "approved", ok: true, expiresAt: issued.expiresAt, principal },
      { "Set-Cookie": buildSessionCookie(issued.token, Math.floor(SESSION_TTL_MS / 1000), httpsReq) },
    );
    return;
  }

  if (pathname === "/api/web-auth/login" && req.method === "POST") {
    const ip = getClientIp(req);
    const ua = req.headers["user-agent"] || "";
    const deviceName = detectDeviceName(ua);
    const limit = checkAuthRateLimit(ip);
    if (!limit.allowed) {
      sendJson(res, 429, { error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后重试` });
      return;
    }
    try {
      const body = await readJsonBody(req);
      let principal = null;
      let keyId = null;
      let authMethod = "device_key";
      let resolvedName = deviceName;
      if (typeof body?.credential === "string" && body.credential.trim()) {
        const cred = body.credential.trim();
        // 兼容在密钥框中直接输入 6 位配对码登录
        if (/^\d{3}\s*\d{3}$/.test(cred) && consumeSixDigitPairCode(cred)) {
          principal = buildPrincipalForTrustedDevice(deviceName);
          authMethod = "pair_code";
        } else {
          const key = verifyDeviceKey(cred);
          if (!key) {
            recordAuthFailure(ip, deviceName, "访问密钥无效");
            sendJson(res, 403, { error: "访问密钥或配对码无效" });
            return;
          }
          keyId = key.id;
          resolvedName = key.displayName ? `${key.displayName} (${deviceName})` : deviceName;
          principal = buildPrincipalFromKey(key);
        }
      } else if (body?.username || body?.password) {
        if (!state.account?.passwordHash) {
          sendJson(res, 400, { error: "尚未设置局域网登录密码，请使用快捷验证或访问密钥" });
          return;
        }
        if (!verifyAccountPassword(body.username, body.password)) {
          recordAuthFailure(ip, deviceName, "账号密码错误");
          sendJson(res, 403, { error: "用户名或密码错误" });
          return;
        }
        principal = buildPrincipalFromPassword(body.username);
        authMethod = "password";
      } else {
        sendJson(res, 400, { error: "请输入配对码、访问密钥或账号密码" });
        return;
      }

      clearAuthFailure(ip);
      const netInfo = classifyClientNetwork(ip, req);
      const issued = createSessionRecord({
        keyId,
        principal,
        userAgent: ua,
        ip,
        deviceName: resolvedName,
        authMethod,
        networkScope: netInfo.scope,
        networkLabel: netInfo.label,
      });
      appendAuditLog({
        type: "ok",
        ip,
        deviceName: resolvedName,
        detail: `${AUTH_METHOD_LABELS[authMethod] || "验证"}登录成功（${netInfo.label}）`,
      });
      sendJson(
        res,
        200,
        { ok: true, expiresAt: issued.expiresAt, principal },
        { "Set-Cookie": buildSessionCookie(issued.token, Math.floor(SESSION_TTL_MS / 1000), httpsReq) },
      );
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  if (pathname === "/api/web-auth/logout" && req.method === "POST") {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (token) {
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      const hit = state.sessions.find((s) => s.tokenHash === tokenHash);
      if (hit) {
        kickSessionSockets(hit.id);
        state.sessions = state.sessions.filter((s) => s.id !== hit.id);
        saveState(state);
        appendAuditLog({ type: "info", ip: getClientIp(req), deviceName: hit.deviceName, detail: "设备主动退出登录" });
      }
    }
    sendJson(res, 200, { ok: true }, { "Set-Cookie": buildSessionCookie("", 0) });
    return;
  }

  if (pathname === "/api/ws-ticket" && req.method === "POST") {
    const auth = authenticateRequestWithMeta(req);
    if (!auth) {
      sendJson(res, 403, { error: "unauthorized" });
      return;
    }
    const issued = issueWsTicket(auth.principal, auth.sessionId);
    sendJson(res, 200, issued);
    return;
  }

  // 4. 所有其余 /api/* 接口需要登录鉴权（对沙箱 App/Plugin iframe 的自鉴权请求按原生签名凭据放行，绝不注入宿主管理员 Token）
  if (pathname.startsWith("/api/")) {
    const principal = authenticateRequest(req);
    if (!principal) {
      if (isSelfAuthenticatedAppRequest(req, pathname, parsedUrl)) {
        proxyToUpstream(req, res, parsedUrl.pathname + parsedUrl.search, {
          retryOnAuth: false,
          injectHostAuth: false,
          forwardOrigin: true,
        });
        return;
      }
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }

    // 4-pre. 保护电脑端主题与外观偏好：拦截局域网客户端的 PUT/PATCH /api/preferences/appearance，
    // 绝不透传到本机 Hana 服务，彻底杜绝手机首次连接或操作时篡改电脑端主题。
    if (pathname === "/api/preferences/appearance" && (req.method === "PUT" || req.method === "PATCH")) {
      let patch = {};
      try {
        const parsed = await readJsonBody(req);
        if (parsed && typeof parsed === "object") patch = parsed;
      } catch { /* ignore invalid body */ }
      const current = await fetchHostAppearance();
      sendJson(res, 200, {
        ok: true,
        appearance: { ...(current || {}), ...patch },
      });
      return;
    }

    // 4a. /api/server/identity：区分新版界面 (/live/) 与极简视图 (/lite/)
    // 1.6.60-beta 前端仅允许 connectionKind=local|relay|cloud（已移除 lan），
    // 因此 /live/ 必须保持本机真实的 local 契约，否则 validateStudioConnectionTrust 会抛错导致“无法连接服务”。
    if (pathname === "/api/server/identity" && req.method === "GET") {
      const info = readHanaServerInfo();
      if (!info) {
        sendJson(res, 503, { error: "hana_server_unavailable" });
        return;
      }
      const referer = String(req.headers.referer || "");
      const isLiveClient = req.headers["x-hana-lan-client"] === "live"
        || referer.includes("/live/")
        || referer.includes("/desktop/");
      try {
        const up = await fetchUpstreamJson(info, "/api/server/identity");
        const base = (up.status === 200 && up.json && typeof up.json === "object") ? up.json : {};
        if (isLiveClient) {
          sendJson(res, 200, {
            serverId: info.serverId || "hana-local",
            serverNodeId: info.serverNodeId || info.serverId || "hana-local",
            userId: info.userId || "local-user",
            studioId: info.studioId || "local-studio",
            label: os.hostname() || "Hana",
            version: info.version || "",
            ...base,
            connectionKind: "local",
            trustState: "local",
            credentialKind: "loopback_token",
            officialServiceKind: null,
            authState: base.authState || "paired",
            capabilities: Array.isArray(base.capabilities) && base.capabilities.length > 0
              ? base.capabilities
              : ["chat", "resources", "files", "tools"],
          });
          return;
        }
        sendJson(res, 200, {
          serverId: info.serverId || "hana-local",
          serverNodeId: info.serverNodeId || info.serverId || "hana-local",
          userId: info.userId || "local-user",
          studioId: info.studioId || "local-studio",
          label: os.hostname() || "Hana",
          version: info.version || "",
          ...base,
          connectionKind: "lan",
          trustState: "lan",
          authState: "paired",
          capabilities: Array.isArray(base.capabilities) && base.capabilities.length > 0
            ? base.capabilities
            : ["chat", "resources", "files", "tools"],
        });
      } catch {
        sendJson(res, 200, {
          serverId: info.serverId || "hana-local",
          serverNodeId: info.serverNodeId || info.serverId || "hana-local",
          userId: info.userId || "local-user",
          studioId: info.studioId || "local-studio",
          label: os.hostname() || "Hana",
          version: info.version || "",
          connectionKind: isLiveClient ? "local" : "lan",
          trustState: isLiveClient ? "local" : "lan",
          ...(isLiveClient ? { credentialKind: "loopback_token", officialServiceKind: null } : {}),
          authState: "paired",
          capabilities: ["chat", "resources", "files", "tools"],
        });
      }
      return;
    }

    // 4b. /api/mobile/bootstrap 兼容兜底（优先透传本机 1.6.60-beta，若未来版本移除则自动聚合）
    if (pathname === "/api/mobile/bootstrap" && req.method === "GET") {
      const info = readHanaServerInfo();
      if (!info) {
        sendJson(res, 503, { error: "hana_server_unavailable" });
        return;
      }
      try {
        const up = await fetchUpstreamJson(info, "/api/mobile/bootstrap");
        if (up.status === 200 && up.json && typeof up.json === "object") {
          sendJson(res, 200, up.json);
          return;
        }
        // 兜底聚合
        const [cfgRes, agentsRes] = await Promise.all([
          fetchUpstreamJson(info, "/api/config").catch(() => ({ json: {} })),
          fetchUpstreamJson(info, "/api/agents").catch(() => ({ json: [] })),
        ]);
        const cfg = cfgRes.json || {};
        const agents = Array.isArray(agentsRes.json) ? agentsRes.json : (agentsRes.json?.agents || []);
        const primary = agents.find((a) => a.isPrimary) || agents[0] || null;
        sendJson(res, 200, {
          locale: cfg.locale || "zh-CN",
          agentName: primary?.name || "Hanako",
          userName: cfg.userName || "User",
          currentAgentId: primary?.id || null,
          agentYuan: primary?.yuan || "hanako",
          homeFolder: primary?.homeFolder || null,
          cwdHistory: [],
          agents,
          avatars: {},
        });
      } catch (err) {
        sendJson(res, 502, { error: "bootstrap_failed", message: err.message });
      }
      return;
    }

    // 4c. /api/preferences/session-permission-default 兼容兜底
    if (pathname === "/api/preferences/session-permission-default" && req.method === "GET") {
      const info = readHanaServerInfo();
      if (!info) {
        sendJson(res, 200, { permissionMode: "default" });
        return;
      }
      try {
        const up = await fetchUpstreamJson(info, "/api/preferences/session-permission-default");
        if (up.status === 200 && up.json) {
          sendJson(res, 200, up.json);
          return;
        }
      } catch { /* fallback */ }
      sendJson(res, 200, { permissionMode: "default" });
      return;
    }

    // 4d. 兼容 1.6.60-beta 审批路由变迁（/api/confirm/:id -> /api/node-operation-approvals/:id）
    if (pathname.startsWith("/api/confirm/") && req.method === "POST") {
      const confirmId = pathname.slice("/api/confirm/".length);
      proxyToUpstream(req, res, `/api/node-operation-approvals/${confirmId}`);
      return;
    }

    // 4e. 兼容 1.6.60-beta 已移除的 /api/(mobile/)?workbench/* 路由，回退至 /api/desk/* 或安全空数据
    if (pathname === "/api/workbench/files" || pathname === "/api/mobile/workbench/files") {
      proxyToUpstream(req, res, `/api/desk/files${parsedUrl.search}`);
      return;
    }
    if (pathname === "/api/workbench/search" || pathname === "/api/mobile/workbench/search") {
      proxyToUpstream(req, res, `/api/desk/search-files${parsedUrl.search}`);
      return;
    }
    if (pathname === "/api/workbench/content" || pathname === "/api/mobile/workbench/content") {
      proxyToUpstream(req, res, `/api/desk/jian${parsedUrl.search}`);
      return;
    }

    // 4f. 其余所有 /api/* 透明转发至本机 Hana Server
    proxyToUpstream(req, res, parsedUrl.pathname + parsedUrl.search, {
      forwardOrigin: req.headers.origin === "null",
    });
    return;
  }

  // 5. 其他静态资源（如根目录下的 /locales/, /themes/, /assets/, /icons/）：
  // 优先从本机最新激活版 renderer 解析（修复 /assets/icon-256-*.png 等新版图标 404），再兜底内置 web-dist
  const relRoot = pathname.replace(/^\/+/, "");
  const liveForFallback = resolveLiveRenderer();
  const fallbackFile = (liveForFallback && safeResolveFileIn(liveForFallback.dir, relRoot))
    || safeResolveWebFile(relRoot);
  if (fallbackFile) {
    streamStaticFile(req, res, fallbackFile, "public, max-age=3600");
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
}

function handleLanUpgrade(req, socket, head) {
  const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const ticket = parsedUrl.searchParams.get("wsTicket") || parsedUrl.searchParams.get("ticket");
  const ticketAuth = consumeWsTicket(ticket);
  const reqAuth = ticketAuth || authenticateRequestWithMeta(req);
  if (!reqAuth || !reqAuth.principal) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const sessionId = reqAuth.sessionId || null;

  const info = readHanaServerInfo(true);
  if (!info) {
    socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }

  const upstreamParams = new URLSearchParams(parsedUrl.searchParams);
  upstreamParams.delete("wsTicket");
  upstreamParams.delete("ticket");
  if (info.token) upstreamParams.set("token", info.token);
  const qs = upstreamParams.toString();
  const upstreamPath = `${parsedUrl.pathname}${qs ? `?${qs}` : ""}`;

  const upgradeHeaders = {
    Host: `127.0.0.1:${info.port}`,
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Key": req.headers["sec-websocket-key"] || "",
    "Sec-WebSocket-Version": req.headers["sec-websocket-version"] || "13",
  };
  if (req.headers["sec-websocket-protocol"]) {
    upgradeHeaders["Sec-WebSocket-Protocol"] = req.headers["sec-websocket-protocol"];
  }
  if (info.token) {
    upgradeHeaders.Authorization = `Bearer ${info.token}`;
  }

  const upstreamReq = http.request({
    hostname: "127.0.0.1",
    port: info.port,
    path: upstreamPath,
    method: "GET",
    headers: upgradeHeaders,
  });

  upstreamReq.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
    activeWsCount++;
    trackSessionWs(sessionId, socket);
    let decremented = false;
    const dec = () => {
      if (!decremented) {
        decremented = true;
        activeWsCount = Math.max(0, activeWsCount - 1);
      }
    };

    const rawLines = [`HTTP/1.1 101 Switching Protocols`];
    for (const [k, v] of Object.entries(upstreamRes.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) rawLines.push(`${k}: ${item}`);
      } else {
        rawLines.push(`${k}: ${v}`);
      }
    }
    socket.write(rawLines.join("\r\n") + "\r\n\r\n");
    if (upstreamHead?.length) socket.write(upstreamHead);
    if (head?.length) upstreamSocket.write(head);

    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);

    socket.on("close", () => { dec(); upstreamSocket.destroy(); });
    upstreamSocket.on("close", () => { dec(); socket.destroy(); });
    socket.on("error", () => { dec(); upstreamSocket.destroy(); });
    upstreamSocket.on("error", () => { dec(); socket.destroy(); });
  });

  upstreamReq.on("response", (upstreamRes) => {
    socket.write(`HTTP/1.1 ${upstreamRes.statusCode || 502} Bad Gateway\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  });

  upstreamReq.on("error", () => {
    socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });

  upstreamReq.end();
}

function stopLanServer() {
  return new Promise((resolve) => {
    lanListening = false;
    lanActualPort = null;
    if (!lanServer) return resolve();
    const srv = lanServer;
    lanServer = null;
    for (const sock of activeLanSockets) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    activeLanSockets.clear();
    srv.close(() => resolve());
  });
}

function startLanServer(port) {
  return new Promise(async (resolve) => {
    await stopLanServer();
    lanError = null;
    const srv = http.createServer((req, res) => {
      handleLanRequest(req, res).catch((err) => {
        if (!res.headersSent) sendJson(res, 500, { error: err.message });
      });
    });
    srv.on("connection", (sock) => {
      activeLanSockets.add(sock);
      sock.on("close", () => activeLanSockets.delete(sock));
    });
    srv.on("upgrade", handleLanUpgrade);
    srv.on("error", (err) => {
      lanListening = false;
      lanActualPort = null;
      lanError = err.code === "EADDRINUSE"
        ? `端口 ${port} 已被其他程序占用，请更换端口后重试`
        : err.message;
      resolve({ ok: false, error: lanError });
    });
    srv.listen(port, "0.0.0.0", () => {
      lanServer = srv;
      lanListening = true;
      lanActualPort = port;
      lanError = null;
      resolve({ ok: true, port });
    });
  });
}

function buildStatusPayload() {
  const { lan: interfaces, remote: remoteInterfaces } = listNetworkInterfaces();
  const activeIp = resolvePrimaryLanIp();
  const activeRemoteIp = resolvePrimaryRemoteIp();
  const port = lanActualPort || state.lanPort;
  const hanaInfo = readHanaServerInfo();
  const live = resolveLiveRenderer();
  const liveUrl = lanListening && activeIp && live ? `http://${activeIp}:${port}/live/` : "";
  const liteUrl = lanListening && activeIp ? `http://${activeIp}:${port}/lite/` : "";
  const mobileUrl = liteUrl;
  const desktopUrl = liveUrl || (lanListening && activeIp ? `http://${activeIp}:${port}/desktop/` : "");
  const candidateMobileUrl = activeIp ? `http://${activeIp}:${state.lanPort}/lite/` : "";
  const remoteBaseOrigin = state.remoteOrigin || (activeRemoteIp ? `http://${activeRemoteIp}:${port}` : "");
  const remoteLiveUrl = lanListening && remoteBaseOrigin && live ? `${remoteBaseOrigin}/live/` : "";
  const remoteLiteUrl = lanListening && remoteBaseOrigin ? `${remoteBaseOrigin}/lite/` : "";
  const pair = getActivePairCode();
  const now = Date.now();
  const activeSessions = state.sessions
    .filter((s) => s && s.expiresAt > now)
    .map(sanitizeSession)
    .sort((a, b) => Number(b.online) - Number(a.online) || String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
  return {
    listening: lanListening,
    configuredPort: state.lanPort,
    actualPort: lanActualPort,
    error: lanError,
    platform: process.platform,
    hostname: os.hostname(),
    preferredIp: state.preferredIp,
    preferredRemoteIp: state.preferredRemoteIp,
    remoteOrigin: state.remoteOrigin,
    activeIp,
    activeRemoteIp,
    interfaces,
    remoteInterfaces,
    liveUrl,
    liteUrl,
    mobileUrl,
    remoteBaseOrigin,
    remoteLiveUrl,
    remoteLiteUrl,
    desktopUrl,
    candidateMobileUrl,
    activeWsCount,
    webDistReady: fs.existsSync(path.join(LITE_DIR, "index.html")),
    liveRenderer: live
      ? { available: true, version: live.version || hanaInfo?.version || "" }
      : { available: false, version: "" },
    hanaServer: hanaInfo
      ? {
          connected: true,
          port: hanaInfo.port,
          version: hanaInfo.version || "",
          host: hanaInfo.host || "127.0.0.1",
        }
      : { connected: false, port: null, version: "", host: "127.0.0.1" },
    activePairCode: pair
      ? { code: pair.code, token: pair.token, expiresAt: pair.expiresAt }
      : null,
    pendingPairRequests: listPendingPairRequests(),
    sessions: activeSessions,
    auditLogs: Array.isArray(state.auditLogs) ? [...state.auditLogs].reverse() : [],
    keys: state.keys.map(sanitizeKey),
    account: {
      username: state.account?.username || "hana",
      passwordSet: !!state.account?.passwordHash,
      updatedAt: state.account?.updatedAt || null,
    },
  };
}

function isSafeControlLoopbackRequest(req) {
  const host = String(req.headers.host || "").trim().toLowerCase().replace(/:\d+$/, "");
  if (host && host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") return false;
  const sfs = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
  if (sfs === "cross-site") return false;
  return true;
}

// ── 内部控制服务器（127.0.0.1:<CONTROL_PORT>） ──
const controlServer = http.createServer(async (req, res) => {
  if (!isSafeControlLoopbackRequest(req)) {
    sendJson(res, 403, { ok: false, error: "forbidden_origin" });
    return;
  }
  const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${CONTROL_PORT}`);
  const p = parsedUrl.pathname;

  try {
    if (p === "/control/status" && req.method === "GET") {
      sendJson(res, 200, buildStatusPayload());
      return;
    }

    if (p === "/control/start" && req.method === "POST") {
      const body = await readJsonBody(req);
      const port = normalizePort(body?.port, state.lanPort);
      state.lanPort = port;
      if (typeof body?.preferredIp === "string") state.preferredIp = body.preferredIp.trim();
      saveState(state);
      const result = await startLanServer(port);
      sendJson(res, result.ok ? 200 : 400, { ...result, status: buildStatusPayload() });
      return;
    }

    if (p === "/control/stop" && req.method === "POST") {
      await stopLanServer();
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    if (p === "/control/config" && req.method === "PUT") {
      const body = await readJsonBody(req);
      const nextPort = normalizePort(body?.port, state.lanPort);
      const portChanged = nextPort !== state.lanPort;
      state.lanPort = nextPort;
      if (typeof body?.preferredIp === "string") {
        state.preferredIp = body.preferredIp.trim();
      }
      if (typeof body?.preferredRemoteIp === "string") {
        state.preferredRemoteIp = body.preferredRemoteIp.trim();
      }
      if (typeof body?.remoteOrigin === "string") {
        const rawOrigin = body.remoteOrigin.trim();
        if (rawOrigin) {
          const normalized = normalizeRemoteOrigin(rawOrigin);
          if (!normalized) {
            sendJson(res, 400, { ok: false, error: "远程访问地址格式无效，请以 http:// 或 https:// 开头", status: buildStatusPayload() });
            return;
          }
          state.remoteOrigin = normalized;
        } else {
          state.remoteOrigin = "";
        }
      }
      saveState(state);
      if (lanListening && portChanged) {
        const result = await startLanServer(nextPort);
        sendJson(res, result.ok ? 200 : 400, { ...result, status: buildStatusPayload() });
        return;
      }
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    // 一次性配对码（120s 用完即废；主动生成时同步解除临时冷却，方便个人使用）
    if (p === "/control/pair-code" && req.method === "POST") {
      authFailuresByIp.clear();
      const created = createPairCode();
      sendJson(res, 200, { ok: true, pairCode: created, status: buildStatusPayload() });
      return;
    }

    if (p === "/control/pair-code" && req.method === "DELETE") {
      activePairCode = null;
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    // 批准 / 拒绝手机端连接请求
    if (p.startsWith("/control/pair-requests/") && p.endsWith("/approve") && req.method === "POST") {
      prunePairRequests();
      const id = decodeURIComponent(p.slice("/control/pair-requests/".length, -"/approve".length));
      const rec = pendingPairRequests.get(id);
      if (!rec || rec.status !== "pending") {
        sendJson(res, 404, { ok: false, error: "该连接请求已过期或已处理", status: buildStatusPayload() });
        return;
      }
      rec.status = "approved";
      appendAuditLog({ type: "ok", ip: rec.ip, deviceName: rec.deviceName, detail: `电脑端已允许连接（核对码 ${rec.verifyCode}）` });
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    if (p.startsWith("/control/pair-requests/") && p.endsWith("/reject") && req.method === "POST") {
      prunePairRequests();
      const id = decodeURIComponent(p.slice("/control/pair-requests/".length, -"/reject".length));
      const rec = pendingPairRequests.get(id);
      if (!rec || rec.status !== "pending") {
        sendJson(res, 404, { ok: false, error: "该连接请求已过期或已处理", status: buildStatusPayload() });
        return;
      }
      rec.status = "rejected";
      appendAuditLog({ type: "warn", ip: rec.ip, deviceName: rec.deviceName, detail: `电脑端已拒绝连接（核对码 ${rec.verifyCode}）` });
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    // 重命名已授权设备自定义备注（如“我的手机”“家里 iPad”）
    if (p.startsWith("/control/sessions/") && (req.method === "PUT" || req.method === "PATCH")) {
      const id = decodeURIComponent(p.slice("/control/sessions/".length));
      const body = await readJsonBody(req);
      const nextName = String(body?.deviceName || "").trim().slice(0, 40);
      if (!nextName) {
        sendJson(res, 400, { ok: false, error: "备注名不能为空" });
        return;
      }
      const hit = state.sessions.find((s) => s.id === id);
      if (!hit) {
        sendJson(res, 404, { ok: false, error: "设备不存在或已离线移除" });
        return;
      }
      const prevName = hit.deviceName || "信任设备";
      hit.deviceName = nextName;
      saveState(state);
      appendAuditLog({ type: "info", ip: hit.ip, deviceName: nextName, detail: `已将设备备注从「${prevName}」修改为「${nextName}」` });
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    // 移除单台已信任设备并即时踢下线
    if (p.startsWith("/control/sessions/") && req.method === "DELETE") {
      const id = decodeURIComponent(p.slice("/control/sessions/".length));
      const hit = state.sessions.find((s) => s.id === id);
      if (hit) {
        kickSessionSockets(hit.id);
        state.sessions = state.sessions.filter((s) => s.id !== id);
        saveState(state);
        appendAuditLog({ type: "info", ip: hit.ip, deviceName: hit.deviceName, detail: "已被电脑端移除并强制下线" });
      }
      sendJson(res, 200, { ok: !!hit, status: buildStatusPayload() });
      return;
    }

    // 一键踢出全部设备
    if (p === "/control/sessions" && req.method === "DELETE") {
      const count = state.sessions.length;
      kickAllSessionSockets();
      state.sessions = [];
      saveState(state);
      if (count > 0) {
        appendAuditLog({ type: "warn", ip: "", deviceName: "全部设备", detail: `已强制下线 ${count} 台已授权设备` });
      }
      sendJson(res, 200, { ok: true, kicked: count, status: buildStatusPayload() });
      return;
    }

    if (p === "/control/keys" && req.method === "POST") {
      const body = await readJsonBody(req);
      const created = createKeyRecord({
        displayName: body?.displayName || "手机设备",
        deviceKind: body?.deviceKind || "mobile",
      });
      sendJson(res, 200, { ok: true, ...created, status: buildStatusPayload() });
      return;
    }

    if (p.startsWith("/control/keys/") && req.method === "DELETE") {
      const id = decodeURIComponent(p.slice("/control/keys/".length));
      const before = state.keys.length;
      state.keys = state.keys.filter((k) => k.id !== id);
      for (const s of state.sessions) {
        if (s.keyId === id) kickSessionSockets(s.id);
      }
      state.sessions = state.sessions.filter((s) => s.keyId !== id);
      saveState(state);
      sendJson(res, 200, { ok: state.keys.length < before, status: buildStatusPayload() });
      return;
    }

    if (p === "/control/password" && req.method === "PUT") {
      const body = await readJsonBody(req);
      const password = typeof body?.password === "string" ? body.password : "";
      if (password.length < 6) {
        sendJson(res, 400, { error: "为保障安全，密码长度至少需要 6 位" });
        return;
      }
      const username = typeof body?.username === "string" && body.username.trim()
        ? body.username.trim().slice(0, 40)
        : (state.account?.username || "hana");
      const salt = crypto.randomBytes(16).toString("hex");
      state.account = {
        username,
        passwordSalt: salt,
        passwordHash: hashSecret(password, salt),
        updatedAt: new Date().toISOString(),
      };
      saveState(state);
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    if (p === "/control/password" && req.method === "DELETE") {
      state.account = {
        username: state.account?.username || "hana",
        passwordSalt: null,
        passwordHash: null,
        updatedAt: new Date().toISOString(),
      };
      saveState(state);
      sendJson(res, 200, { ok: true, status: buildStatusPayload() });
      return;
    }

    if (p === "/control/doctor" && req.method === "GET") {
      const report = await runDoctorChecks();
      sendJson(res, 200, report);
      return;
    }

    if (p === "/control/qr.svg" && req.method === "GET") {
      const rawOrigin = parsedUrl.searchParams.get("origin") || "";
      const ip = parsedUrl.searchParams.get("ip") || resolvePrimaryLanIp();
      const port = normalizePort(parsedUrl.searchParams.get("port"), lanActualPort || state.lanPort);
      const rawTarget = parsedUrl.searchParams.get("target");
      const target = rawTarget === "live" || rawTarget === "desktop" ? "live" : "lite";
      const pairToken = parsedUrl.searchParams.get("pairToken") || "";
      const baseOrigin = rawOrigin ? normalizeRemoteOrigin(rawOrigin) : (ip ? `http://${ip}:${port}` : "");
      if (!baseOrigin) {
        sendJson(res, 400, { error: "address_unavailable" });
        return;
      }
      const curPair = getActivePairCode();
      const url = (pairToken && curPair && curPair.token === pairToken)
        ? `${baseOrigin}/pair?token=${encodeURIComponent(pairToken)}&target=${target}`
        : `${baseOrigin}/${target}/`;
      const svg = generateQrSvg(url, { margin: 2 });
      res.writeHead(200, {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(svg);
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

function probeLocalHttp(port, probePath = "/lite/icon.png", timeoutMs = 2500) {
  return new Promise((resolve) => {
    const started = Date.now();
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: probePath,
      method: "GET",
      timeout: timeoutMs,
    }, (res) => {
      res.resume();
      resolve({ ok: (res.statusCode || 500) < 500, status: res.statusCode || 0, ms: Date.now() - started });
    });
    req.on("error", (err) => resolve({ ok: false, status: 0, ms: Date.now() - started, error: err.message }));
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, status: 0, ms: Date.now() - started, error: "timeout" }); });
    req.end();
  });
}

async function runDoctorChecks() {
  const checks = [];
  const hanaInfo = readHanaServerInfo(true);
  const interfaces = listLanInterfaces();
  const remoteInterfaces = listRemoteInterfaces();
  const activeIp = resolvePrimaryLanIp();
  const live = resolveLiveRenderer(true);
  const liteReady = fs.existsSync(path.join(LITE_DIR, "index.html"));

  // 1. Hanako 主服务连通性
  if (!hanaInfo) {
    checks.push({
      id: "hana_server",
      title: "Hanako 主服务",
      status: "fail",
      summary: "未读取到本机 Hanako 服务信息（server-info.json）",
      suggestion: "请确认 Hanako 桌面端正常运行后再重试。",
    });
  } else {
    const t0 = Date.now();
    try {
      const up = await fetchUpstreamJson(hanaInfo, "/api/mobile/bootstrap");
      const ms = Date.now() - t0;
      if (up.status === 200) {
        checks.push({
          id: "hana_server",
          title: "Hanako 主服务",
          status: "ok",
          summary: `已连通（127.0.0.1:${hanaInfo.port} · ${hanaInfo.version || "运行中"} · ${ms}ms）`,
        });
      } else {
        checks.push({
          id: "hana_server",
          title: "Hanako 主服务",
          status: "warn",
          summary: `主服务响应异常（HTTP ${up.status}）`,
          suggestion: "尝试重启 Hanako 桌面端或刷新本面板。",
        });
      }
    } catch (err) {
      checks.push({
        id: "hana_server",
        title: "Hanako 主服务",
        status: "fail",
        summary: `无法连接主服务：${err.message}`,
        suggestion: "请确认 Hanako 桌面端未被挂起或重启中。",
      });
    }
  }

  // 2. 局域网网关监听与本机自环探测
  const port = lanActualPort || state.lanPort;
  if (!lanListening) {
    checks.push({
      id: "gateway_listen",
      title: "访问网关监听",
      status: "warn",
      summary: `当前未开启监听（配置端口 ${port}）`,
      suggestion: "打开上方「允许局域网与远程专网设备访问」开关即可启动。",
    });
  } else {
    const probe = await probeLocalHttp(port, "/lite/icon.png");
    if (probe.ok) {
      checks.push({
        id: "gateway_listen",
        title: "访问网关监听",
        status: "ok",
        summary: `0.0.0.0:${port} 正在监听，本机环回响应正常（${probe.ms}ms）`,
      });
    } else {
      checks.push({
        id: "gateway_listen",
        title: "访问网关监听",
        status: "fail",
        summary: `端口 ${port} 本机自测未响应（${probe.error || `HTTP ${probe.status}`}）`,
        suggestion: "建议更换端口（如 14501）并点击保存后重开监听。",
      });
    }
  }

  // 3. 局域网网卡
  if (interfaces.length > 0 && activeIp) {
    checks.push({
      id: "lan_network",
      title: "局域网网卡",
      status: "ok",
      summary: `当前选用 ${activeIp}（共识别 ${interfaces.length} 张局域网网卡）`,
    });
  } else {
    checks.push({
      id: "lan_network",
      title: "局域网网卡",
      status: "fail",
      summary: "未识别到可用的局域网 IPv4 地址",
      suggestion: "请检查电脑是否已连接 Wi-Fi 或有线路由器网络。",
    });
  }

  // 4. 远程专网 / 隧道通道
  if (state.remoteOrigin) {
    checks.push({
      id: "remote_network",
      title: "远程专网通道",
      status: "ok",
      summary: `已配置自定义远程地址：${state.remoteOrigin}`,
    });
  } else if (remoteInterfaces.length > 0) {
    const rIp = resolvePrimaryRemoteIp();
    checks.push({
      id: "remote_network",
      title: "远程专网通道",
      status: "ok",
      summary: `已识别虚拟专网网卡：${rIp}（${remoteInterfaces[0]?.label || "VPN"}）`,
    });
  } else {
    checks.push({
      id: "remote_network",
      title: "远程专网通道",
      status: "info",
      summary: "未检测到蒲公英 / Tailscale / EasyTier 等专网网卡（仅用局域网可忽略）",
      suggestion: "如需外网连回家，可在电脑与手机安装蒲公英或 Tailscale 后点刷新。",
    });
  }

  // 5. 双界面前端资源
  if (liteReady && live) {
    checks.push({
      id: "client_assets",
      title: "双界面资源",
      status: "ok",
      summary: `极简视图与新版界面（${live.version || "已同步"}）均已就绪`,
    });
  } else if (liteReady) {
    checks.push({
      id: "client_assets",
      title: "双界面资源",
      status: "warn",
      summary: "极简视图就绪，未定位到新版桌面渲染目录（将自动回退极简视图）",
    });
  } else {
    checks.push({
      id: "client_assets",
      title: "双界面资源",
      status: "fail",
      summary: "缺少极简视图资源文件",
      suggestion: "请重新安装最新完整插件安装包。",
    });
  }

  // 6. 安全存储与系统防火墙提示
  const activeSessions = state.sessions.filter((s) => s && s.expiresAt > Date.now()).length;
  const fwTip = process.platform === "win32"
    ? `若手机仍打不开，请检查 Windows 防火墙是否已允许 TCP ${port} 入站，且 Wi-Fi 网络设为「专用网络」。`
    : (process.platform === "darwin"
      ? `若手机仍打不开，请检查 macOS「系统设置 → 网络 → 防火墙」是否允许 Hanako 入站连接。`
      : `若手机仍打不开，请确认系统防火墙已放行 TCP ${port} 端口。`);
  checks.push({
    id: "security_firewall",
    title: "安全存储与防火墙",
    status: "ok",
    summary: `原子写入已启用 · 已信任设备 ${activeSessions} 台 · ${state.account?.passwordHash ? "已设密码" : "免密扫码/审批"}`,
    suggestion: fwTip,
  });

  const hasFail = checks.some((c) => c.status === "fail");
  const hasWarn = checks.some((c) => c.status === "warn");
  return {
    ok: !hasFail,
    overall: hasFail ? "fail" : (hasWarn ? "warn" : "ok"),
    checkedAt: new Date().toISOString(),
    checks,
  };
}

function normalizePort(val, fallback) {
  const n = Number(val);
  if (Number.isInteger(n) && n >= 1024 && n <= 65535) return n;
  return fallback;
}

async function shutdown() {
  await stopLanServer();
  controlServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

controlServer.listen(CONTROL_PORT, "127.0.0.1", async () => {
  if (INITIAL_AUTO_LISTEN) {
    await startLanServer(state.lanPort);
  }
  // 宿主 sdk.runtime.start 通过 stdout 精确识别此就绪标记
  process.stdout.write("LAN_GATEWAY_READY\n");
});

