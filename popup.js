// popup.js — 状态展示 + 三种发送入口（页面解析 / 捕获列表 / 手动粘贴）。
const $ = (id) => document.getElementById(id);
const status = $("status");
function setStatus(ok, text) {
  status.className = ok ? "ok" : "err";
  status.textContent = text;
}

function send(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));
}

async function init() {
  const st = await send({ type: "getState" });
  if (!st) { setStatus(false, "无法连接后台脚本"); return; }

  if (!st.serverConfigured) {
    $("pageInfo").textContent = "未配置远程 Gopeed 地址";
    setStatus(false, "请先点击右上角「设置」填写远程 Gopeed 地址与 Token");
    $("openOptions").addEventListener("click", () => chrome.runtime.openOptionsPage());
    return;
  }
  $("openOptions").addEventListener("click", () => chrome.runtime.openOptionsPage());

  // 当前页面
  if (st.isMissavTab) {
    $("pageInfo").textContent = "MissAV 视频页：" + (st.tabTitle || st.tabUrl).slice(0, 60);
    $("btnExtract").style.display = "";
    $("btnExtract").addEventListener("click", async () => {
      $("btnExtract").disabled = true;
      setStatus(true, "正在页面内解析并探测候选…");
      const r = await send({ type: "extractAndSend" });
      $("btnExtract").disabled = false;
      setStatus(!!r.ok, r.ok ? "已创建任务：" + (r.name || "") : "失败：" + r.error);
    });
  } else {
    $("pageInfo").textContent = "当前不是 missav.ws 页面（可直接粘贴 m3u8）";
  }

  // 捕获列表
  if (st.captured && st.captured.length) {
    $("secCaptured").style.display = "";
    const list = $("capturedList");
    st.captured.forEach((item) => {
      const row = document.createElement("div");
      row.className = "cap";
      const code = document.createElement("code");
      code.textContent = item.url;
      const btn = document.createElement("button");
      btn.textContent = "发送";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const r = await send({ type: "sendUrl", url: item.url, referer: st.tabUrl });
        btn.disabled = false;
        setStatus(!!r.ok, r.ok ? "已创建任务：" + (r.name || "") : "失败：" + r.error);
      });
      row.appendChild(code);
      row.appendChild(btn);
      list.appendChild(row);
    });
  }

  // 手动粘贴
  $("btnSend").addEventListener("click", async () => {
    const url = $("pasteUrl").value.trim();
    if (!url) { setStatus(false, "请输入 m3u8 或下载链接"); return; }
    $("btnSend").disabled = true;
    const r = await send({ type: "sendUrl", url: url, referer: st.isMissavTab ? st.tabUrl : undefined });
    $("btnSend").disabled = false;
    setStatus(!!r.ok, r.ok ? "已创建任务：" + (r.name || "") : "失败：" + r.error);
  });
}

init();
