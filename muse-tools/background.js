const SHARED_FOLDER_CHECK = "muse-tools-shared-folder-version-check";
const WAKE_CHECK = "muse-tools-wake-check";

async function ensureWakeCheck() {
  const alarm = await chrome.alarms.get(WAKE_CHECK);
  if (!alarm) await chrome.alarms.create(WAKE_CHECK, { periodInMinutes: 1 });
}

async function signalWakeCheck() {
  try {
    const tabs = await chrome.tabs.query({ url: "https://muse.ai/*" });
    for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: "muse-tools-wake-check" }).catch(() => {});
  } catch {}
}

async function ensureSharedFolderCheck() {
  const alarm = await chrome.alarms.get(SHARED_FOLDER_CHECK);
  if (!alarm) await chrome.alarms.create(SHARED_FOLDER_CHECK, { periodInMinutes: 1 });
}

async function checkSharedFolderVersion() {
  try {
    const url = `${chrome.runtime.getURL("manifest.json")}?check=${Date.now()}`;
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return;
    const diskManifest = await response.json();
    const loadedVersion = chrome.runtime.getManifest().version;
    if (diskManifest.version && diskManifest.version !== loadedVersion) chrome.runtime.reload();
  } catch {
    // A temporary read failure should not interrupt the extension.
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureSharedFolderCheck();
  ensureWakeCheck();
  checkSharedFolderVersion();
});

chrome.runtime.onStartup.addListener(() => { ensureSharedFolderCheck(); ensureWakeCheck(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SHARED_FOLDER_CHECK) checkSharedFolderVersion();
  if (alarm.name === WAKE_CHECK) { signalWakeCheck(); retryAutoOffUsage().catch(() => {}); }
});
ensureSharedFolderCheck();
ensureWakeCheck();

const DEFAULT_USAGE_SERVER = "http://100.90.0.1:18090";
// 예전에 저장된 center 주소는 기본 IP 주소로 바꿔 표·전송에 쓴다.
const normalizeUsageServer = (v) => { const s = String(v || "").trim().replace(/\/$/, ""); return s === "http://center:18090" ? DEFAULT_USAGE_SERVER : s; };
async function attemptUsagePost(base, item) {
  try {
    const res = await fetch(base + "/usage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.roomId || "", value: item.usage, at: item.readAt, resetsAt: item.resetsAt || null }) });
    return res.ok;
  } catch { return false; }
}
async function sendUsageReport(report) {
  const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "", museToolsUsagePending: [], museToolsUsageFailLimit: 3, museToolsUsageRetryMinutes: 30, museToolsUsageFailCount: 0, museToolsUsageAutoOff: false, museToolsUsageAutoOffAt: 0, museToolsUsageLastRetryAt: 0 });
  const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
  const failLimit = Math.max(1, Number(cfg.museToolsUsageFailLimit) || 3);
  const retryMs = Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30) * 60000;
  let queue = [...(cfg.museToolsUsagePending || []), ...(report ? [report] : [])];
  let failCount = Number(cfg.museToolsUsageFailCount) || 0;
  if (!cfg.museToolsUsageSendEnabled) {
    if (!cfg.museToolsUsageAutoOff) return;
    const last = Math.max(Number(cfg.museToolsUsageAutoOffAt) || 0, Number(cfg.museToolsUsageLastRetryAt) || 0);
    if (Date.now() - last < retryMs) {
      await chrome.storage.local.set({ museToolsUsagePending: queue.slice(-20) });
      return;
    }
    if (!queue.length) return;
    const ok = await attemptUsagePost(base, queue[0]);
    if (!ok) {
      await chrome.storage.local.set({ museToolsUsagePending: queue.slice(-20), museToolsUsageLastRetryAt: Date.now(), museToolsUsageSendEnabled: false, museToolsUsageAutoOff: true });
      return;
    }
    queue = queue.slice(1);
    failCount = 0;
    await chrome.storage.local.set({ museToolsUsageSendEnabled: true, museToolsUsageAutoOff: false, museToolsUsageFailCount: 0 });
  }
  const remaining = [];
  let autoOff = false;
  for (let i = 0; i < queue.length; i += 1) {
    const ok = await attemptUsagePost(base, queue[i]);
    if (ok) { failCount = 0; continue; }
    failCount += 1;
    remaining.push(queue[i]);
    if (failCount >= failLimit) {
      remaining.push(...queue.slice(i + 1));
      autoOff = true;
      break;
    }
  }
  await chrome.storage.local.set({
    museToolsUsagePending: remaining.slice(-20),
    museToolsUsageFailCount: failCount,
    ...(autoOff ? { museToolsUsageSendEnabled: false, museToolsUsageAutoOff: true, museToolsUsageAutoOffAt: Date.now() } : {})
  });
}
async function retryAutoOffUsage() {
  const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "", museToolsUsagePending: [], museToolsUsageRetryMinutes: 30, museToolsUsageAutoOff: false, museToolsUsageAutoOffAt: 0, museToolsUsageLastRetryAt: 0 });
  if (cfg.museToolsUsageSendEnabled || !cfg.museToolsUsageAutoOff) return;
  const retryMs = Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30) * 60000;
  const last = Math.max(Number(cfg.museToolsUsageAutoOffAt) || 0, Number(cfg.museToolsUsageLastRetryAt) || 0);
  if (Date.now() - last < retryMs) return;
  if ((cfg.museToolsUsagePending || []).length) { await sendUsageReport(null); return; }
  const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
  let ok = false;
  try { const r = await fetch(base + "/usage", { method: "GET" }); ok = r.ok; } catch {}
  if (ok) await chrome.storage.local.set({ museToolsUsageSendEnabled: true, museToolsUsageAutoOff: false, museToolsUsageFailCount: 0 });
  else await chrome.storage.local.set({ museToolsUsageLastRetryAt: Date.now() });
}
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "muse-tools-usage-report") sendUsageReport({ usage: message.usage, readAt: message.readAt, roomId: message.roomId, resetsAt: message.resetsAt });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-usage-server-check") return false;
  (async () => {
    const cfg = await chrome.storage.local.get({ museToolsUsageSendEnabled: true, museToolsUsageServer: "" });
    if (!cfg.museToolsUsageSendEnabled) { sendResponse({ ok: false }); return; }
    const base = normalizeUsageServer(cfg.museToolsUsageServer) || DEFAULT_USAGE_SERVER;
    try { const r = await fetch(base + "/usage", { method: "GET" }); sendResponse({ ok: r.ok }); } catch { sendResponse({ ok: false }); }
  })();
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["muse-tools-usage-names-get", "muse-tools-usage-names-post"].includes(message?.type)) return false;
  (async () => {
    const bases = (Array.isArray(message.bases) && message.bases.length ? message.bases : [DEFAULT_USAGE_SERVER])
      .map((b) => normalizeUsageServer(b));
    let failReason = "connection";
    for (const base of bases) {
      try {
        // 허락이 없으면 연결 실패와 구분해 이유를 남긴다.
        let permitted = true;
        try { permitted = await chrome.permissions.contains({ origins: [new URL(base).origin + "/*"] }); } catch { permitted = false; }
        if (!permitted) { failReason = "permission"; continue; }
        // 뒷단(service worker)에서 불러온다. https 페이지에서 http 주소를 직접 부르면 막힐 수 있다.
        // 주소가 안 닿아 오래 걸리면 시간 제한으로 끊고 다음 주소로 넘어간다.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        let res;
        try {
          res = message.type.endsWith("-get")
            ? await fetch(base + "/usage", { method: "GET", cache: "no-store", signal: controller.signal })
            : await fetch(base + "/names", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message.names || {}), signal: controller.signal });
        } finally { clearTimeout(timer); }
        if (!res.ok) { failReason = "connection"; continue; }
        const data = message.type.endsWith("-get") ? await res.json().catch(() => null) : null;
        if (message.type.endsWith("-get")) {
          const rows = data?.usage || data?.names || data?.items || data?.rows || data;
          const count = Array.isArray(rows) ? rows.length : (rows && typeof rows === "object" ? Object.keys(rows).length : 0);
          if (!count) { failReason = "empty"; continue; }
        }
        sendResponse({ ok: true, base, data });
        return;
      } catch { failReason = "connection"; }
    }
    sendResponse({ ok: false, reason: failReason });
  })();
  return true;
});

chrome.action.onClicked.addListener((tab) => {
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "muse-tools-toggle-settings" }).catch(() => {});
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-request-origin") return false;
  chrome.permissions.request({ origins: [message.origin] })
    .then((ok) => sendResponse({ ok }))
    .catch(() => sendResponse({ ok: false }));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "muse-tools-contains-origin") return false;
  chrome.permissions.contains({ origins: [message.origin] })
    .then((ok) => sendResponse({ ok }))
    .catch(() => sendResponse({ ok: false }));
  return true;
});
