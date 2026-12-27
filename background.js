// background.js — MV3 Service Worker：
// 1. webRequest 被动捕获播放器加载的 m3u8（按标签页缓存，弹窗一键发送）；
// 2. 点击扩展/右键菜单时注入 inpage.js 的 pageExtractAndProbe 在页面内
//    解析 + 探测（走真实浏览器网络栈，Cloudflare 放行）；
// 3. 通过 Gopeed REST API（POST /api/v1/tasks，X-Api-Token 鉴权）把任务
//    （m3u8 地址 + 跨站请求头）发送到远程 Gopeed 下载并自动合并 MP4。

importScripts("shared.js");
// 注意：inpage.js 的函数不能直接作为 executeScript 的 func 传来用——
// 闭包引用的工具函数在页面 MAIN world 里不存在。必须分两步：
// ① 把 inpage.js 注入页面 MAIN world；② 再用 func 调用它暴露的全局。

const DEFAULT_SETTINGS = {
  serverUrl: "",
  token: "",
  cdnCookie: "",
  ua: "",
  quality: "best",
};

// ---------- 设置 ----------
async function getSettings() {
  const st = await chrome.storage.local.get("settings");
  return Object.assign({}, DEFAULT_SETTINGS, st.settings || {});
}

// ---------- m3u8 被动捕获（按标签页） ----------
const capturedM3u8 = new Map(); // tabId -> [{url, ts}]
const CDN_URL_FILTERS = [
  "*://*.surrit.com/*",
  "*://surrit.com/*",
  "*://*.nineyu.com/*",
  "*://nineyu.com/*",
  "*://*.fourhoi.com/*",
  "*://fourhoi.com/*",
  "*://*.mrstcdn.store/*",
];

chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId < 0) return;
    if (!isM3u8Url(details.url)) return;
    let list = capturedM3u8.get(details.tabId) || [];
    list = list.filter((x) => x.url !== details.url);
    list.unshift({ url: details.url, ts: Date.now() });
    if (list.length > 20) list = list.slice(0, 20);
    capturedM3u8.set(details.tabId, list);
  },
  { urls: CDN_URL_FILTERS, types: ["xmlhttprequest"] }
);

chrome.tabs.onRemoved.addListener((tabId) => capturedM3u8.delete(tabId));

function getCaptured(tabId) {
  return capturedM3u8.get(tabId) || [];
}

// ---------- 上下文菜单 ----------
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "missav-gopeed-page",
      title: "解析此页面并发送到 Gopeed",
      contexts: ["page"],
      documentUrlPatterns: ["*://missav.ws/*", "*://www.missav.ws/*"],
    });
    chrome.contextMenus.create({
      id: "missav-gopeed-link",
      title: "用 Gopeed 下载此链接",
      contexts: ["link", "video", "audio"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "missav-gopeed-page") {
    const r = await extractAndSend(tab);
    notifyResult(r);
  } else if (info.menuItemId === "missav-gopeed-link") {
    const url = info.linkUrl || info.srcUrl || info.frameUrl;
    if (!url) return;
    const referer = info.pageUrl || "https://missav.ws/";
    const r = await sendUrlToGopeed(url, referer, null);
    notifyResult(r);
  }
});

// ---------- 消息处理（popup 调用） ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === "getState") {
        const settings = await getSettings();
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse({
          settings: settings,
          serverConfigured: !!normalizeServerUrl(settings.serverUrl),
          isMissavTab: !!(tab && isMissavPage(tab.url)),
          tabUrl: tab ? tab.url : "",
          tabTitle: tab ? tab.title || "" : "",
          captured: tab ? getCaptured(tab.id) : [],
        });
        return;
      }
      if (msg.type === "extractAndSend") {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab) {
          sendResponse({ ok: false, error: "未找到活动标签页" });
          return;
        }
        const r = await extractAndSend(tab);
        notifyResult(r);
        sendResponse(r);
        return;
      }
      if (msg.type === "sendUrl") {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const referer =
          (tab && isMissavPage(tab.url) && tab.url) || msg.referer || "https://missav.ws/";
        const r = await sendUrlToGopeed(msg.url, referer, msg.title || null);
        notifyResult(r);
        sendResponse(r);
        return;
      }
      if (msg.type === "testConnection") {
        const r = await testConnection(msg.serverUrl, msg.token);
        sendResponse(r);
        return;
      }
      sendResponse({ ok: false, error: "未知消息类型: " + msg.type });
    } catch (err) {
      sendResponse({ ok: false, error: String((err && err.message) || err) });
    }
  })();
  return true; // 异步 sendResponse
});

// ---------- 页面内解析 + 探测 ----------
async function extractAndSend(tab) {
  const settings = await getSettings();
  const server = normalizeServerUrl(settings.serverUrl);
  if (!server) {
    return { ok: false, error: "未配置远程 Gopeed 地址，请先打开扩展选项设置" };
  }
  let r;
  try {
    // ① 页面 MAIN world 注入提取器（拿到页面真实 Cookie / TLS 指纹 / 跨站头）
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      files: ["inpage.js"],
    });
    // ② 在页面内执行提取 + 探测
    const res = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: (cfg) => window.__missavPageProbe(cfg),
      args: [{ quality: (settings.quality || "best").toString() }],
    });
    r = res && res[0] && res[0].result;
  } catch (err) {
    return { ok: false, error: "页面脚本执行失败: " + err.message };
  }
  if (!r) return { ok: false, error: "页面脚本无返回结果" };
  if (!r.ok) return r;

  const headers = buildHlsHeaders({
    ua: settings.ua,
    cdnCookie: settings.cdnCookie,
    referer: r.pageUrl,
    origin: safeOrigin(r.pageUrl),
  });
  return createGopeedTask(server, settings.token, r.url, headers, sanitizeName(r.title) + ".mp4");
}

// ---------- 直接发送 URL ----------
async function sendUrlToGopeed(url, referer, title) {
  const settings = await getSettings();
  const server = normalizeServerUrl(settings.serverUrl);
  if (!server) {
    return { ok: false, error: "未配置远程 Gopeed 地址，请先打开扩展选项设置" };
  }
  const headers = buildHlsHeaders({
    ua: settings.ua,
    cdnCookie: settings.cdnCookie,
    referer: referer,
    origin: safeOrigin(referer),
  });
  const name = title ? sanitizeName(title) + ".mp4" : nameFromUrl(url) + ".mp4";
  return createGopeedTask(server, settings.token, url, headers, name);
}

// ---------- Gopeed REST API ----------
async function createGopeedTask(server, token, url, headers, name) {
  const body = {
    req: {
      url: url,
      extra: { header: headers },
    },
    opts: { name: name },
  };
  const h = { "Content-Type": "application/json" };
  if (token) h["X-Api-Token"] = token;
  let resp;
  try {
    resp = await fetch(server + "/api/v1/tasks", {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    });
  } catch (err) {
    return { ok: false, error: "连接远程 Gopeed 失败: " + err.message };
  }
  let data = null;
  try { data = await resp.json(); } catch (_) {}
  if (!resp.ok) {
    const msg = (data && data.message) || "HTTP " + resp.status;
    if (resp.status === 401) {
      return { ok: false, error: "鉴权失败（401）：请检查 API Token 是否与 Gopeed 设置一致" };
    }
    return { ok: false, error: "创建任务失败: " + msg };
  }
  return { ok: true, taskId: data && data.data, name: name, url: url };
}

async function testConnection(serverUrl, token) {
  const server = normalizeServerUrl(serverUrl);
  if (!server) return { ok: false, error: "地址为空" };
  const h = {};
  if (token) h["X-Api-Token"] = token;
  let resp;
  try {
    resp = await fetch(server + "/api/v1/tasks?page=1&limit=1", { headers: h });
  } catch (err) {
    return { ok: false, error: "无法连接: " + err.message };
  }
  if (resp.status === 401) {
    return { ok: false, error: "连接成功但鉴权失败（401）：Token 不正确" };
  }
  if (!resp.ok) {
    return { ok: false, error: "HTTP " + resp.status };
  }
  return { ok: true, message: "连接成功" };
}

// ---------- 通知 ----------
function notifyResult(r) {
  try {
    chrome.notifications.create({
      type: "basic",
      title: r.ok ? "已发送到 Gopeed" : "发送失败",
      message: r.ok
        ? (r.name || r.url || "") + "\n（远程 Gopeed 开始 HLS 下载并合并 MP4）"
        : String(r.error || "未知错误").slice(0, 300),
      iconUrl: "icons/icon128.png",
    });
  } catch (_) {}
}

// ---------- 小工具 ----------
function safeOrigin(u) {
  try { return new URL(u).origin; } catch (_) { return "https://missav.ws"; }
}

function nameFromUrl(u) {
  try {
    const segs = new URL(u).pathname.split("/").filter(Boolean);
    const uuidRe = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    let base = "";
    const uuid = segs.find((s) => uuidRe.test(s));
    const q = segs.find((s) => /^\d{3,4}p$/i.test(s));
    if (uuid) base = uuid.slice(0, 8);
    if (q) base += (base ? "-" : "") + q.toLowerCase();
    if (!base) base = (segs[segs.length - 1] || "hls").replace(/\.m3u8([\?#].*)?$/i, "") || "hls";
    return base.replace(/[\\/:*?"<>|]/g, "_");
  } catch (_) {
    return "hls";
  }
}
