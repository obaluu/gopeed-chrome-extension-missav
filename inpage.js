// inpage.js — 注入到 missav.ws 页面执行的提取 + 探测逻辑。
// 独立函数，不引用 chrome.*，便于在 Node vm 中做单元测试。
// 关键优势：这里的 fetch 由真实浏览器发出，自动携带正确的 Cookie / TLS 指纹 /
// Sec-Fetch 头（跨站 cors），Cloudflare 必定放行——与页面播放器的请求完全一致。

/**
 * 页面内提取 m3u8 并探测可用候选，返回 Promise<{...}>。
 * @param {{quality?: string}} cfg  // quality: best | lowest | 2160p/1440p/1080p/720p/480p/360p
 * 返回 { ok: true, url, title, pageUrl, probed } 或
 *      { ok: false, error, title, pageUrl, tried }
 */
async function pageExtractAndProbe(cfg) {
  cfg = cfg || {};
  var UUID_RE_SRC = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";

  function cleanM3u8Url(u) {
    return u.replace(/\\\//g, "/").replace(/[\s\S]*(?=https?:\/\/)/, "");
  }

  function extractM3u8(html) {
    // Strategy 1: yt-dlp 式 packed 拆解
    var START = "m3u8|";
    var END = "|playlist|source";
    var si = html.indexOf(START);
    var ei = html.indexOf(END);
    if (si !== -1 && ei !== -1 && ei > si + START.length) {
      var segment = html.substring(si + START.length, ei);
      var parts = segment.split("|");
      var videoIndex = parts.indexOf("video");
      if (videoIndex > 0 && videoIndex + 1 < parts.length) {
        var protocol = parts[videoIndex - 1];
        var videoFormat = parts[videoIndex + 1];
        var m3u8Path = parts.slice(0, 5).reverse().join("-");
        var basePath = parts.slice(5, videoIndex - 1).reverse().join(".");
        if (/^https?$/.test(protocol) && basePath.indexOf(".") !== -1) {
          return (
            protocol + "://" + basePath + "/" + m3u8Path + "/" + videoFormat +
            "/" + parts[videoIndex] + ".m3u8"
          );
        }
      }
    }
    // Strategy 1.5: 通用 Dean Edwards packer 解码
    var decoded = unpackPackedScripts(html);
    if (decoded) {
      var m = decoded.match(/https?:\/\/[^\s"'<>]+\.m3u8/);
      if (m) return cleanM3u8Url(m[0]);
    }
    // Strategy 2: unofficial-api 式
    var m2 = html.match(/'m3u8([\s\S]*?)video/);
    if (m2) {
      var p2 = m2[1].split("|").reverse();
      if (p2.length >= 9) {
        return p2[1] + "://" + p2[2] + "." + p2[3] + "/" + p2[4] + "-" + p2[5] +
          "-" + p2[6] + "-" + p2[7] + "-" + p2[8] + "/playlist.m3u8";
      }
    }
    // Strategy 3: 直链扫描
    var m3 = html.match(/https?:\/\/[^\s"'<>]+\.m3u8/);
    if (m3) return cleanM3u8Url(m3[0]);
    return null;
  }

  function unpackPackedScripts(html) {
    var re = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(\s*(['"])\|\7\s*\)/g;
    var out = "";
    var m;
    while ((m = re.exec(html)) !== null) {
      try {
        out += "\n" + decodePacked(m[2], parseInt(m[3], 10), parseInt(m[4], 10), m[6]);
      } catch (_) {}
    }
    return out ? out : null;
  }

  function decodePacked(p, a, c, k) {
    var words = k.split("|");
    function e(n) {
      var s = "";
      do {
        var r = n % a;
        s = (r > 35 ? String.fromCharCode(r + 29) : r.toString(36)) + s;
        n = Math.floor(n / a);
      } while (n > 0);
      return s;
    }
    var map = {};
    for (var i = c - 1; i >= 0; i--) {
      if (words[i]) map[e(i)] = words[i];
    }
    return p.replace(/\b\w+\b/g, function (w) {
      return Object.prototype.hasOwnProperty.call(map, w) ? map[w] : w;
    });
  }

  function extractUuids(html) {
    var out = [];
    var seen = {};
    var add = function (u) {
      if (!u) return;
      u = u.toLowerCase();
      if (!seen[u] && out.length < 5) {
        seen[u] = 1;
        out.push(u);
      }
    };
    var seekRe = new RegExp("(?:https?:)?//[^\\s\"'<>\\\\]+/(" + UUID_RE_SRC + ")/seek/", "gi");
    var m;
    while ((m = seekRe.exec(html)) !== null) add(m[1]);
    var ctxRe = new RegExp("(?:m3u8|surrit|nineyu|fourhoi)[^a-z0-9]{0,80}(" + UUID_RE_SRC + ")", "gi");
    while ((m = ctxRe.exec(html)) !== null) add(m[1]);
    var anyRe = new RegExp("\\b(" + UUID_RE_SRC + ")\\b", "gi");
    while ((m = anyRe.exec(html)) !== null) add(m[1]);
    return out;
  }

  function buildCandidates(m3u8Url, uuids) {
    var list = [];
    var push = function (u) {
      if (u && list.indexOf(u) === -1) list.push(u);
    };
    if (m3u8Url) {
      var m = m3u8Url.match(/^(https?:\/\/)([^/]+)(\/[\s\S]*)$/i);
      if (m) {
        push(m3u8Url);
        var scheme = m[1];
        var host = m[2].toLowerCase();
        var path = m[3];
        var hosts = [];
        var seenHost = {};
        var addHost = function (h) {
          h = (h || "").toLowerCase();
          if (h && !seenHost[h]) {
            seenHost[h] = 1;
            hosts.push(h);
          }
        };
        if (/^c\./.test(host)) addHost(host.replace(/^c\./, ""));
        else addHost("c." + host);
        if (/(^|\.)surrit\./.test(host)) addHost("surrit.mrstcdn.store");
        var brand = host.match(/^(?:c\.)?(surrit|nineyu|fourhoi)\.(com|store)$/);
        if (brand) {
          ["surrit", "nineyu", "fourhoi"].forEach(function (b) {
            ["com", "store"].forEach(function (t) {
              addHost(b + "." + t);
              addHost("c." + b + "." + t);
            });
          });
        }
        hosts.forEach(function (h) {
          push(scheme + h + path);
        });
      }
    }
    (uuids || []).slice(0, 3).forEach(function (uuid) {
      ["https://surrit.com/", "https://c.surrit.com/", "https://surrit.mrstcdn.store/"].forEach(
        function (base) {
          push(base + uuid + "/playlist.m3u8");
        }
      );
    });
    return list;
  }

  /**
   * 从主清单解析全部变体（#EXT-X-STREAM-INF 行 + 紧随其后的变体 URI）。
   * 高度优先取 RESOLUTION 属性；URL 路径带画质段时（如 .../1080p/video.m3u8）
   * RESOLUTION 缺失也据此推 height。
   */
  function parseVariants(masterBody, baseUrl) {
    var variants = [];
    var re = /#EXT-X-STREAM-INF:([^\r\n]*)\r?\n([^\r\n#][^\r\n]*)/g;
    var m;
    while ((m = re.exec(masterBody)) !== null) {
      var uri = resolveUrl(m[2].trim(), baseUrl);
      if (!uri) continue;
      var bwMatch = m[1].match(/BANDWIDTH=(\d+)/i);
      var resMatch = m[1].match(/RESOLUTION=(\d+)x(\d+)/i);
      var lbMatch = uri.match(/(?:^|\/)(\d{3,4})p(?:\/|\?|$)/i);
      var height = resMatch ? parseInt(resMatch[2], 10) : 0;
      if (!height && lbMatch) height = parseInt(lbMatch[1], 10);
      variants.push({
        url: uri,
        height: height,
        bandwidth: bwMatch ? parseInt(bwMatch[1], 10) : 0,
      });
    }
    return variants;
  }

  /** 把画质设置归一成高度："1080p" -> 1080；无法解析返回 NaN。 */
  function qualityToHeight(q) {
    var m = String(q || "").match(/^(\d{3,4})p?$/i);
    return m ? parseInt(m[1], 10) : NaN;
  }

  /**
   * 按「质量」设置从主清单挑选变体（与 gopeed-extension-missav 保持一致）：
   *   best / 空 -> 最高码率（默认行为，等同原 pickBestVariant）；
   *   lowest -> 最低码率；
   *   具体画质（如 1080p）-> 高度精确匹配，其次优先不低于目标的最小高度（更高画质），
   *   再次不高于目标的最大高度，最后才回退最高码率。
   * 返回变体对象 { url, height, bandwidth }；解析失败返回 null。
   */
  function pickVariant(masterBody, baseUrl, quality) {
    var variants = parseVariants(masterBody, baseUrl);
    if (variants.length === 0) return null;
    var q = String(quality || "best").toLowerCase();
    function byBandwidth(list, wantMax) {
      var pick = list[0];
      for (var i = 1; i < list.length; i++) {
        if (wantMax ? list[i].bandwidth > pick.bandwidth : list[i].bandwidth < pick.bandwidth) {
          pick = list[i];
        }
      }
      return pick;
    }
    if (q === "lowest") return byBandwidth(variants, false);
    if (q !== "best") {
      var target = qualityToHeight(q);
      if (!isNaN(target)) {
        for (var i = 0; i < variants.length; i++) {
          if (variants[i].height === target) return variants[i];
        }
        var ceil = null;
        var floor = null;
        for (var j = 0; j < variants.length; j++) {
          var h = variants[j].height;
          if (!h) continue;
          if (h >= target && (!ceil || h < ceil.height)) ceil = variants[j];
          if (h <= target && (!floor || h > floor.height)) floor = variants[j];
        }
        if (ceil) return ceil;
        if (floor) return floor;
      }
    }
    return byBandwidth(variants, true);
  }

  function resolveUrl(uri, base) {
    if (!uri) return null;
    if (/^https?:\/\//i.test(uri)) return uri;
    try {
      return new URL(uri, base).toString();
    } catch (_) {}
    if (uri.charAt(0) === "/") {
      var bm = base.match(/^(https?:\/\/[^/]+)/i);
      if (bm) return bm[1] + uri;
    }
    return null;
  }

  var html = document.documentElement.outerHTML;
  var title = (document.title || "missav-video").trim();
  var pageUrl = location.href;

  var m3u8Url = extractM3u8(html);
  var uuids = extractUuids(html);
  if (!m3u8Url && uuids.length === 0) {
    return { ok: false, error: "页面中未找到 m3u8 或视频 UUID", title: title, pageUrl: pageUrl };
  }

  var candidates = buildCandidates(m3u8Url, uuids);
  // 页面内探测：浏览器自动补 Origin/Referer/Sec-Fetch-Site: cross-site + Cookie
  var working = null;
  var workingBody = null;
  var tried = [];
  for (var i = 0; i < candidates.length && i < 20; i++) {
    var cand = candidates[i];
    tried.push(cand);
    try {
      var resp = await fetch(cand, { credentials: "omit" });
      if (!resp.ok) continue;
      var text = await resp.text();
      if (text.indexOf("#EXTM3U") === -1) continue;
      working = cand;
      workingBody = text;
      break;
    } catch (_) {}
  }
  if (!working) {
    return {
      ok: false,
      error: "页面内探测全部失败（共 " + tried.length + " 个候选）",
      tried: tried.slice(0, 5),
      title: title,
      pageUrl: pageUrl,
    };
  }

  // 探测同目录主清单（变体列表所在页面），再按 cfg.quality 选择清晰度
  // （默认 highest bitrate，等同原 autoUpgrade 行为）
  if (working && working.indexOf("/playlist.m3u8") === -1) {
    var masterUrl = working.replace(/\/[^/]+\.m3u8$/, "/playlist.m3u8");
    if (masterUrl !== working) {
      try {
        var mr = await fetch(masterUrl, { credentials: "omit" });
        if (mr.ok) {
          var mt = await mr.text();
          if (mt.indexOf("#EXTM3U") !== -1) {
            working = masterUrl;
            workingBody = mt;
          }
        }
      } catch (_) {}
    }
  }
  if (workingBody && workingBody.indexOf("#EXT-X-STREAM-INF") !== -1) {
    var variant = pickVariant(workingBody, working, cfg.quality);
    if (variant) working = variant.url;
  }

  return { ok: true, url: working, title: title, pageUrl: pageUrl, probed: tried.length };
}

// 供 background.js 第二步注入调用（globalThis 兼容 SW importScripts 环境）
globalThis.__missavPageProbe = pageExtractAndProbe;

