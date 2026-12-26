(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  if (window.__museToolsAutoAccept) return;
  window.__museToolsAutoAccept = true;

  // 승인·파일을 나누지 않는다. 자동 수락 토글 하나만 있고,
  // data-hatch-approval-primary-action="true" 표시가 있는 버튼만 찾아 누른다.
  // 검토 배너는 누르지 않고, 글자·파일 형식·차단 단어로 판별하지 않는다.
  let enabled = false;
  let globalPaused = false;
  let history = [];
  let scanTimer = null;
  const clickedButtons = new WeakSet();

  const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
  const isVisible = (element) => Boolean(element.getClientRects().length)
    && getComputedStyle(element).visibility !== "hidden"
    && getComputedStyle(element).display !== "none";
  const labelOf = (element) => clean(element.innerText || element.textContent
    || element.getAttribute("aria-label") || element.title || "");

  function record(summary) {
    history = [...history, { at: Date.now(), text: summary }].slice(-30);
    safeStorageSet({ museToolsApprovalHistory: history });
  }

  function scan() {
    scanTimer = null;
    if (!enabled || globalPaused) return;
    if (window.__museToolsUsageReading) { scheduleScan(); return; }
    const buttons = [...document.querySelectorAll('button[data-hatch-approval-primary-action="true"]')]
      .filter((button) => !button.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle,#mainmuse-nudge-panel"))
      .filter(isVisible);
    for (const button of buttons) {
      if (clickedButtons.has(button) || button.dataset.museToolsAutoAccepted === "1") continue;
      if (button.disabled || button.getAttribute("aria-disabled") === "true") continue;
      // 누르기 전에 표시해 같은 버튼을 반복해서 누르지 않는다.
      clickedButtons.add(button);
      button.dataset.museToolsAutoAccepted = "1";
      window.__museToolsPriorityAt = Date.now();
      record(`자동 수락 클릭: ${labelOf(button).slice(0, 95) || "기본 동작 버튼"}`);
      try { button.click(); } catch {}
      window.__museToolsPriorityAt = Date.now();
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(scan, 200);
  }

  const resolveEnabled = (stored) => stored.museToolsAutoAcceptEnabled != null
    ? Boolean(stored.museToolsAutoAcceptEnabled)
    : Boolean(stored.museToolsApprovalEnabled) && Boolean(stored.museToolsFileAcceptEnabled);

  window.addEventListener("muse-tools-usage-done", scheduleScan);
  window.addEventListener("focus", scheduleScan);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleScan(); });
  safeStorageGet({
    museToolsAutoAcceptEnabled: null,
    museToolsApprovalEnabled: true,
    museToolsFileAcceptEnabled: true,
    museToolsGlobalPaused: false,
    museToolsApprovalHistory: []
  }, (stored) => {
    if (!stored || typeof stored !== "object") return;
    enabled = resolveEnabled(stored);
    globalPaused = Boolean(stored.museToolsGlobalPaused);
    history = Array.isArray(stored.museToolsApprovalHistory) ? stored.museToolsApprovalHistory : [];
    if (document.body) {
      new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true, attributes: true });
    }
    scheduleScan();
    setInterval(scheduleScan, 3000);
  });

  safeOnChanged((changes, area) => {
    if (area !== "local") return;
    if (changes.museToolsGlobalPaused) globalPaused = Boolean(changes.museToolsGlobalPaused.newValue);
    if (changes.museToolsAutoAcceptEnabled) enabled = Boolean(changes.museToolsAutoAcceptEnabled.newValue);
    else if (changes.museToolsApprovalEnabled || changes.museToolsFileAcceptEnabled) {
      safeStorageGet({
        museToolsAutoAcceptEnabled: null,
        museToolsApprovalEnabled: true,
        museToolsFileAcceptEnabled: true
      }, (stored) => { if (stored) { enabled = resolveEnabled(stored); if (enabled && !globalPaused) scheduleScan(); } });
    }
    if (changes.museToolsApprovalHistory) history = changes.museToolsApprovalHistory.newValue || [];
    if (enabled && !globalPaused) scheduleScan();
  });
})();
