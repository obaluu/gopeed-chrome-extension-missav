// options.js — 读写设置（chrome.storage.local）+ 测试连接。
const $ = (id) => document.getElementById(id);
const msg = $("msg");
function setMsg(ok, text) {
  msg.className = ok ? "ok" : "err";
  msg.textContent = text;
}

function send(msgObj) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msgObj, resolve));
}

async function load() {
  const st = await chrome.storage.local.get("settings");
  const s = st.settings || {};
  $("serverUrl").value = s.serverUrl || "";
  $("token").value = s.token || "";
  $("cdnCookie").value = s.cdnCookie || "";
  $("ua").value = s.ua || "";
  $("quality").value = s.quality || "best";
}

function collect() {
  return {
    serverUrl: $("serverUrl").value.trim(),
    token: $("token").value.trim(),
    cdnCookie: $("cdnCookie").value.trim(),
    ua: $("ua").value.trim(),
    quality: $("quality").value || "best",
  };
}

$("save").addEventListener("click", async () => {
  await chrome.storage.local.set({ settings: collect() });
  setMsg(true, "已保存");
});

$("test").addEventListener("click", async () => {
  const s = collect();
  await chrome.storage.local.set({ settings: s }); // 测试前先保存
  setMsg(true, "测试中…");
  const r = await send({ type: "testConnection", serverUrl: s.serverUrl, token: s.token });
  setMsg(!!r.ok, r.ok ? "✓ " + r.message : "✗ " + r.error);
});

load();
