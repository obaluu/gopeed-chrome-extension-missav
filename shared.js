// shared.js — Service Worker 使用的纯工具函数（无 chrome.* 依赖，可在 Node 中单测）。

// 与用户本地 Chrome 保持一致；用户要求更新到 159（如实测本地版本不同请改这里）。
var DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

/** 规范化远程 Gopeed 地址：去尾部斜杠、去误带的 /api/v1 后缀。 */
function normalizeServerUrl(raw) {
  var u = (raw || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "http://" + u;
  u = u.replace(/\/+$/, "");
  u = u.replace(/\/api\/v1$/i, "");
  return u;
}

/** 任务名清洗：去掉文件名非法字符与站点后缀。 */
function sanitizeName(title) {
  var t = (title || "").replace(/[\\/:*?"<>|]/g, "_").trim();
  t = t.replace(/\s*[-|]\s*MissAV\s*$/i, "");
  return t || "missav-video";
}

/**
 * 构建 HLS 请求头：仿冒 missav.ws 页面播放器发出的跨站子资源请求。
 * surrit.com 的 WAF 依据 Sec-Fetch-Site: cross-site 放行，不要改成 none。
 * @param {{ua?: string, cdnCookie?: string, referer: string, origin: string}} p
 */
function buildHlsHeaders(p) {
  var h = {
    "User-Agent": (p && p.ua) || DEFAULT_UA,
    "Referer": p.referer,
    "Origin": p.origin,
    "Accept": "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Connection": "close", // 实验项：CDN 可能在空闲后静默断开 keep-alive 连接，
    // Gopeed 复用死连接会导致「下载到第一个分片(≈3.5MB)后卡住、状态停在下载中」。
    // 强制每个请求新建连接（Go 会透传并 honor 该头）。，如无效可改回 keep-alive。
    "Accept-Encoding": "identity",
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "cross-site",
  };
  var cdnCookie = ((p && p.cdnCookie) || "").replace(/^Cookie:\s*/i, "").trim();
  if (cdnCookie) h["Cookie"] = cdnCookie;
  return h;
}

/** 判断 URL 是否属于 missav 站点（页面解析目标）。 */
function isMissavPage(url) {
  return /^https?:\/\/(www\.)?missav\.ws\//i.test(url || "");
}

/** 判断 URL 是否为 m3u8 播放列表。 */
function isM3u8Url(url) {
  return /\.m3u8([?#].*)?$/i.test(url || "");
}