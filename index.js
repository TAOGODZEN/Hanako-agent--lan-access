// Hana 局域网访问 v2 App 主入口
// 跨平台兼容 Windows 与 macOS：通过官方托管运行时 (local-machine + external)
// 启动零原生依赖的局域网网关，并向黑板卡片与设置页暴露管理路由。

import crypto from "node:crypto";
import { defineApp } from "./sdk/app-contract/server-client.js";

export const name = "hana-lan-access";

const SERVICE_ID = "lan-gateway";
const READY_MARKER = "LAN_GATEWAY_READY";
const DEFAULT_LAN_PORT = 14500;
const PREFS_KEY = "lan_access_prefs_v1";

function normalizePort(val, fallback = DEFAULT_LAN_PORT) {
  const n = Number(val);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : fallback;
}

function pickControlPort() {
  // 在 32000-49999 之间随机挑选一个控制端口，降低与常见服务冲突的概率
  return 32000 + crypto.randomInt(0, 18000);
}

function errorMessage(err) {
  if (!err) return "未知错误";
  if (typeof err === "string") return err;
  return err.message || String(err);
}

function isPermissionError(err) {
  const code = String(err?.code || "").toLowerCase();
  const msg = errorMessage(err).toLowerCase();
  return (
    code.includes("denied") ||
    code.includes("permission") ||
    code.includes("capability") ||
    msg.includes("permission") ||
    msg.includes("not granted") ||
    msg.includes("capability") ||
    msg.includes("未授权")
  );
}

export default defineApp(async (sdk) => {
  await sdk.logger.info("hana-lan-access loaded");

  let activeRuntimeId = null;
  let startingPromise = null;
  let lastRuntimeError = null;
  let permissionHint = false;

  async function loadPrefs() {
    try {
      const saved = await sdk.storage.global.get(PREFS_KEY);
      if (saved && typeof saved === "object") {
        return {
          enabled: saved.enabled === true,
          lanPort: normalizePort(saved.lanPort, DEFAULT_LAN_PORT),
          preferredIp: typeof saved.preferredIp === "string" ? saved.preferredIp : "",
          preferredRemoteIp: typeof saved.preferredRemoteIp === "string" ? saved.preferredRemoteIp : "",
          remoteOrigin: typeof saved.remoteOrigin === "string" ? saved.remoteOrigin : "",
          autoStart: saved.autoStart !== false,
        };
      }
    } catch {
      // 首次读取失败时回退默认值
    }
    return {
      enabled: false,
      lanPort: DEFAULT_LAN_PORT,
      preferredIp: "",
      preferredRemoteIp: "",
      remoteOrigin: "",
      autoStart: true,
    };
  }

  async function savePrefs(patch) {
    const cur = await loadPrefs();
    const next = {
      ...cur,
      ...patch,
      lanPort: normalizePort(patch?.lanPort ?? cur.lanPort, DEFAULT_LAN_PORT),
    };
    try {
      await sdk.storage.global.set(PREFS_KEY, next);
    } catch (err) {
      await sdk.logger.warn(`savePrefs failed: ${errorMessage(err)}`);
    }
    return next;
  }

  async function waitForRuntimeReady(runtimeId, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const info = await sdk.runtime.get(runtimeId);
      if (!info) {
        throw new Error("局域网网关实例已不存在");
      }
      if (info.service?.state === "ready") {
        return info;
      }
      if (info.state === "failed" || info.state === "exited" || info.state === "stopped") {
        throw new Error(`局域网网关提前退出 (state=${info.state}, exitCode=${info.exitCode ?? "unknown"})`);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error("等待局域网网关就绪超时");
  }

  async function findExistingReadyRuntime() {
    try {
      const list = await sdk.runtime.list();
      const items = Array.isArray(list) ? list : (Array.isArray(list?.runtimes) ? list.runtimes : []);
      const hit = items.find(
        (r) => r && (r.service?.id === SERVICE_ID || r.runtimeId === activeRuntimeId) &&
          (r.state === "ready" || r.state === "starting"),
      );
      if (hit?.runtimeId) {
        activeRuntimeId = hit.runtimeId;
        if (hit.service?.state !== "ready") {
          await waitForRuntimeReady(hit.runtimeId);
        }
        return hit.runtimeId;
      }
    } catch {
      // ignore
    }
    activeRuntimeId = null;
    return null;
  }

  async function ensureGatewayRuntime({ autoListen = false } = {}) {
    const existing = await findExistingReadyRuntime();
    if (existing) return existing;
    if (startingPromise) return startingPromise;

    startingPromise = (async () => {
      const prefs = await loadPrefs();
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        const controlPort = pickControlPort();
        try {
          const started = await sdk.runtime.start({
            runtime: "node",
            entry: "runtime/gateway.mjs",
            profile: "local-machine",
            network: "external",
            args: [
              "--control-port", String(controlPort),
              "--lan-port", String(prefs.lanPort),
              "--auto-listen", autoListen ? "true" : "false",
            ],
            service: {
              id: SERVICE_ID,
              port: controlPort,
              readyMarker: READY_MARKER,
            },
          });
          const rid = started?.runtimeId || started?.id || null;
          if (!rid) {
            throw new Error("宿主未返回 runtimeId");
          }
          if (started?.service?.state !== "ready") {
            await waitForRuntimeReady(rid);
          }
          activeRuntimeId = rid;
          lastRuntimeError = null;
          permissionHint = false;
          await sdk.logger.info(`lan-gateway runtime ready: ${activeRuntimeId} (control=${controlPort})`);
          return activeRuntimeId;
        } catch (err) {
          lastErr = err;
          if (isPermissionError(err)) {
            permissionHint = true;
            lastRuntimeError = "需要授予「本机运行 (local-machine)」与「外网/局域网访问」权限才能启动局域网服务。请在 Hana 设置 → 安全/应用权限 中开启后重试。";
            throw new Error(lastRuntimeError);
          }
          await sdk.logger.warn(`lan-gateway start attempt ${attempt + 1} failed: ${errorMessage(err)}`);
        }
      }
      lastRuntimeError = errorMessage(lastErr);
      throw lastErr || new Error("启动局域网网关失败");
    })();

    try {
      return await startingPromise;
    } finally {
      startingPromise = null;
    }
  }

  async function callGateway(path, init = {}) {
    const runtimeId = await ensureGatewayRuntime({ autoListen: false });
    const res = await sdk.runtime.fetch(runtimeId, path, {
      timeoutMs: 12000,
      ...init,
    });
    return res;
  }

  async function callGatewayJson(path, init = {}) {
    const res = await callGateway(path, init);
    const text = typeof res.text === "function"
      ? await res.text()
      : (typeof res.body === "string" ? res.body : "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { status: res.status || 200, data };
  }

  // 如果上次用户开启了局域网访问且允许自启，后台尝试自动拉起
  void (async () => {
    const prefs = await loadPrefs();
    if (prefs.enabled && prefs.autoStart) {
      try {
        await ensureGatewayRuntime({ autoListen: true });
      } catch (err) {
        await sdk.logger.warn(`auto-start lan-gateway skipped: ${errorMessage(err)}`);
      }
    }
  })();

  await sdk.routes.register((app) => {
    // 聚合状态（给卡片和设置页使用）
    app.get("/state", async (c) => {
      const prefs = await loadPrefs();
      try {
        const { status, data } = await callGatewayJson("/control/status");
        return c.json({
          ok: true,
          prefs,
          runtimeReady: true,
          permissionHint: false,
          error: data?.error || null,
          gateway: data,
        }, status);
      } catch (err) {
        return c.json({
          ok: false,
          prefs,
          runtimeReady: false,
          permissionHint: permissionHint || isPermissionError(err),
          error: lastRuntimeError || errorMessage(err),
          gateway: null,
        }, 200);
      }
    });

    // 开启 / 关闭局域网访问
    app.post("/toggle", async (c) => {
      let body = {};
      try { body = await c.req.json(); } catch { /* ignore */ }
      const enable = body?.enabled === true;
      const prefs = await loadPrefs();
      const port = normalizePort(body?.port ?? prefs.lanPort, DEFAULT_LAN_PORT);
      const preferredIp = typeof body?.preferredIp === "string" ? body.preferredIp.trim() : prefs.preferredIp;

      try {
        if (enable) {
          await savePrefs({ enabled: true, lanPort: port, preferredIp });
          const { status, data } = await callGatewayJson("/control/start", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ port, preferredIp }),
          });
          if (!data?.ok) {
            await savePrefs({ enabled: false });
          }
          return c.json({ ok: !!data?.ok, error: data?.error || null, prefs: await loadPrefs(), gateway: data?.status || null }, status);
        } else {
          await savePrefs({ enabled: false });
          const existing = await findExistingReadyRuntime();
          if (existing) {
            const { data } = await callGatewayJson("/control/stop", { method: "POST" });
            return c.json({ ok: true, error: null, prefs: await loadPrefs(), gateway: data?.status || null });
          }
          return c.json({ ok: true, error: null, prefs: await loadPrefs(), gateway: null });
        }
      } catch (err) {
        await savePrefs({ enabled: false });
        return c.json({
          ok: false,
          permissionHint: permissionHint || isPermissionError(err),
          error: errorMessage(err),
          prefs: await loadPrefs(),
        }, 200);
      }
    });

    // 保存端口 / 首选网卡 / 远程专网地址 / 开机自启
    app.put("/config", async (c) => {
      let body = {};
      try { body = await c.req.json(); } catch { /* ignore */ }
      const cur = await loadPrefs();
      const lanPort = normalizePort(body?.port ?? cur.lanPort, cur.lanPort);
      const preferredIp = typeof body?.preferredIp === "string" ? body.preferredIp.trim() : cur.preferredIp;
      const preferredRemoteIp = typeof body?.preferredRemoteIp === "string" ? body.preferredRemoteIp.trim() : cur.preferredRemoteIp;
      const remoteOrigin = typeof body?.remoteOrigin === "string" ? body.remoteOrigin.trim() : cur.remoteOrigin;
      const autoStart = typeof body?.autoStart === "boolean" ? body.autoStart : cur.autoStart;
      const prefs = await savePrefs({ lanPort, preferredIp, preferredRemoteIp, remoteOrigin, autoStart });

      try {
        const { status, data } = await callGatewayJson("/control/config", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ port: lanPort, preferredIp, preferredRemoteIp, remoteOrigin }),
        });
        return c.json({ ok: !!data?.ok, error: data?.error || null, prefs, gateway: data?.status || null }, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err), prefs }, 200);
      }
    });

    // 生成一次性配对码（120s 用完即废）
    app.post("/pair-code", async (c) => {
      try {
        const { status, data } = await callGatewayJson("/control/pair-code", { method: "POST" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 取消当前配对码
    app.delete("/pair-code", async (c) => {
      try {
        const { status, data } = await callGatewayJson("/control/pair-code", { method: "DELETE" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 允许 / 拒绝手机端连接请求
    app.post("/pair-requests/:id/approve", async (c) => {
      const id = encodeURIComponent(c.req.param("id"));
      try {
        const { status, data } = await callGatewayJson(`/control/pair-requests/${id}/approve`, { method: "POST" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    app.post("/pair-requests/:id/reject", async (c) => {
      const id = encodeURIComponent(c.req.param("id"));
      try {
        const { status, data } = await callGatewayJson(`/control/pair-requests/${id}/reject`, { method: "POST" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 修改已授权设备自定义备注名（使用 app.put 确保 100% 兼容 Hana App SDK 路由注册器）
    app.put("/sessions/:id", async (c) => {
      const id = encodeURIComponent(c.req.param("id"));
      let body = {};
      try { body = await c.req.json(); } catch { /* ignore */ }
      try {
        const { status, data } = await callGatewayJson(`/control/sessions/${id}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceName: body?.deviceName || "" }),
        });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 移除单台已授权设备 / 全部下线
    app.delete("/sessions/:id", async (c) => {
      const id = encodeURIComponent(c.req.param("id"));
      try {
        const { status, data } = await callGatewayJson(`/control/sessions/${id}`, { method: "DELETE" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    app.delete("/sessions", async (c) => {
      try {
        const { status, data } = await callGatewayJson("/control/sessions", { method: "DELETE" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 生成手机 / 电脑访问密钥（高级/兼容）
    app.post("/keys", async (c) => {
      let body = {};
      try { body = await c.req.json(); } catch { /* ignore */ }
      try {
        const { status, data } = await callGatewayJson("/control/keys", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            displayName: body?.displayName || "手机设备",
            deviceKind: body?.deviceKind || "mobile",
          }),
        });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 撤销密钥
    app.delete("/keys/:id", async (c) => {
      const id = encodeURIComponent(c.req.param("id"));
      try {
        const { status, data } = await callGatewayJson(`/control/keys/${id}`, { method: "DELETE" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 设置局域网密码登录
    app.put("/password", async (c) => {
      let body = {};
      try { body = await c.req.json(); } catch { /* ignore */ }
      try {
        const { status, data } = await callGatewayJson("/control/password", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 清空局域网密码
    app.delete("/password", async (c) => {
      try {
        const { status, data } = await callGatewayJson("/control/password", { method: "DELETE" });
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, error: errorMessage(err) }, 500);
      }
    });

    // 连接一键自检诊断（Doctor）
    app.get("/doctor", async (c) => {
      try {
        const { status, data } = await callGatewayJson("/control/doctor");
        return c.json(data, status);
      } catch (err) {
        return c.json({ ok: false, overall: "fail", error: errorMessage(err), checks: [] }, 200);
      }
    });

    // 获取当前局域网或远程专网二维码 SVG（支持传入 origin 或 ip/port，以及 pairToken）
    app.get("/qr.svg", async (c) => {
      const origin = c.req.query("origin") || "";
      const ip = c.req.query("ip") || "";
      const port = c.req.query("port") || "";
      const target = c.req.query("target") || "lite";
      const pairToken = c.req.query("pairToken") || "";
      const qs = new URLSearchParams();
      if (origin) qs.set("origin", origin);
      if (ip) qs.set("ip", ip);
      if (port) qs.set("port", port);
      if (target) qs.set("target", target);
      if (pairToken) qs.set("pairToken", pairToken);
      try {
        const res = await callGateway(`/control/qr.svg?${qs.toString()}`);
        if ((res.status || 200) !== 200) {
          return c.json({ error: "qr_unavailable" }, res.status || 400);
        }
        const svgText = typeof res.text === "function"
          ? await res.text()
          : (typeof res.body === "string" ? res.body : "");
        c.header("Content-Type", "image/svg+xml; charset=utf-8");
        c.header("Cache-Control", "no-store");
        return c.body(svgText);
      } catch (err) {
        return c.json({ error: errorMessage(err) }, 500);
      }
    });
  });
});
