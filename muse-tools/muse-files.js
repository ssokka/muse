(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  const DANGEROUS_EXT = /\.(exe|msi|bat|cmd|ps1|sh|scr|com|jar|apk|dmg|pkg|deb|rpm|vbs|js|jse|wsf|hta|reg|dll|so|bin|run|app)$/i;
  const ACCEPT = /(^|\s)(수락|accept)(하기)?(\s|$|[:,：])/i;
  const REJECT = /^(거절|거부|decline|reject)(?:하기)?(?:\b|\s|[:,：]|$)/i;
  const ALLOW = /^(허용|allow|이\s*사이트에\s*대해\s*허용|항상\s*허용|이\s*작업에\s*대해\s*허용|한\s*번만\s*허용|always\s+allow)(?:하기)?(?:\b|\s|[:,：]|$)/i;
  let enabled = false;
  let globalPaused = false;
  let history = [];
  let scanTimer = null;
  let processing = false;
  // 배너·승인 탭은 한 번만 시도한다. 수락이 없으면 같은 배너·같은 화면에서는 다시 열지 않는다.
  let attemptedKey = null;
  // 검토 배너가 계속 떠 있는 동안은 한 번만 누르고, 사라졌다 다시 뜨거나 내용이 바뀌면 다시 누른다.
  let lastBannerKey = null;
  const processed = new Map();
  const clean = (v) => (v || "").replace(/\s+/g, " ").trim();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const OWN = "#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle,#muse-tools-approval-panel,#mainmuse-nudge-panel";
  const actionElements = (root) => [...root.querySelectorAll("button,[role='button'],input[type='button'],input[type='submit']")].filter((el) => !el.closest(OWN));
  const labelOf = (el) => clean(el.innerText || el.textContent || el.getAttribute("aria-label") || el.value || el.title);
  const isVisible = (el) => Boolean(el.getClientRects().length) && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
  function record(text) {
    history = [...history, { at: Date.now(), text }].slice(-30);
    try { safeStorageSet({ museToolsFileHistory: history }); } catch {}
  }
  function findFileContainer(button) {
    let node = button.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 9; depth += 1, node = node.parentElement) {
      const controls = actionElements(node).filter(isVisible);
      const labels = controls.map(labelOf);
      if (labels.some((l) => ACCEPT.test(l)) && labels.some((l) => REJECT.test(l))) return { node, controls };
      if (clean(node.innerText).length > 1400) break;
    }
    return null;
  }
  function fileNameOf(text) {
    const match = text.match(/[\w가-힣.\- ]+\.[A-Za-z0-9]{1,10}\b/);
    return match ? match[0].trim() : "";
  }
  let alwaysAccessDone = false;
  try { alwaysAccessDone = sessionStorage.getItem("museToolsAlwaysAccessDone") === "1"; } catch {}
  const alwaysAcceptedCards = new Set();
  const markAlwaysAcceptedCard = (btn) => {
    const found = findFileContainer(btn);
    if (found) {
      alwaysAcceptedCards.add(clean(found.node.innerText).slice(0, 1200));
      found.node.dataset.museToolsAlwaysAcceptedCard = "1";
    } else {
      for (const item of collectItems()) alwaysAcceptedCards.add(item.signature);
    }
    const roots = found ? [found.node] : [document];
    for (const root of roots) {
      for (const el of actionElements(root)) {
        if (ACCEPT.test(labelOf(el)) && !/Always Access|항상\s*수락/i.test(labelOf(el))) el.dataset.museToolsAlwaysAcceptedCard = "1";
      }
    }
  };
  const clickAlwaysAccessOnce = () => {
    if (!enabled || globalPaused || alwaysAccessDone) return false;
    const btn = [...document.querySelectorAll("button,[role='button']")].find((b) => /Always Access|항상 수락/i.test(b.textContent || "") && !b.closest(OWN));
    if (btn) { alwaysAccessDone = true; btn.dataset.museToolsAlwaysAccessClicked = "1"; markAlwaysAcceptedCard(btn); try { sessionStorage.setItem("museToolsAlwaysAccessDone", "1"); } catch {} record("항상 수락 클릭, 같은 카드의 직접 수락은 누르지 않음"); btn.click(); return true; }
    return false;
  };
  // 수락 전에 화살표 메뉴를 먼저 펼치고 항상 수락이 있으면 누른다.
  async function expandMenuAndAlways() {
    const arrow = [...document.querySelectorAll("button,[aria-haspopup]")].find((b) => /화살표|메뉴|more|options/i.test(b.getAttribute("aria-label") || "") && !b.closest(OWN) && isVisible(b));
    if (arrow) { arrow.click(); await wait(500); }
    return clickAlwaysAccessOnce();
  }
  function findReviewBanner() {
    // 실제 구조: button data-pel-click="chat_background_approval_review", 안에 span.truncate 검토 글자.
    // 글자가 아니라 이 표시로 배너 버튼을 찾는다.
    return [...document.querySelectorAll('button[data-pel-click="chat_background_approval_review"]')]
      .filter(isVisible)
      .find((el) => !el.closest(OWN)) || null;
  }
  const SIDEBAR = 'aside,[role="complementary"],[role="dialog"],[data-testid*="sidebar"],[class*="sidebar"],[role="tabpanel"]';
  function isSelected(el) {
    return el.getAttribute("aria-selected") === "true"
      || (el.getAttribute("aria-current") && el.getAttribute("aria-current") !== "false")
      || el.getAttribute("data-state") === "active"
      || /(^|\s)(active|selected)(\s|$)/.test(el.className || "");
  }
  function selectedTab() {
    return [...document.querySelectorAll('[role="tab"]')].filter((el) => isVisible(el) && !el.closest(OWN)).find(isSelected) || null;
  }
  function findApprovalTab() {
    const scored = [];
    for (const el of [...document.querySelectorAll('button,a,[role="tab"],[role="button"],[tabindex]')]) {
      if (!isVisible(el) || el.closest(OWN)) continue;
      const label = labelOf(el);
      const aria = clean(`${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`);
      const testid = el.getAttribute("data-testid") || "";
      if (/검토|자동|수락|허용|거부|거절|닫기|설정|review/i.test(`${label} ${aria}`)) continue;
      const exact = /^(승인|승인\s*탭|approvals?|approval\s*tab)(\s*\d+)?$/i.test(label);
      const ariaTab = /승인\s*탭|approval\s*tab/i.test(aria);
      const testidTab = /approval/i.test(testid);
      const iconTab = !clean(el.textContent || "") && /^(승인|approvals?)$/i.test(aria);
      if (!exact && !ariaTab && !testidTab && !iconTab) continue;
      const inSidebar = Boolean(el.closest(SIDEBAR));
      if (el.getAttribute("role") !== "tab" && !inSidebar && !ariaTab && !testidTab && !iconTab) continue;
      const score = el.getAttribute("role") === "tab" ? 0 : exact ? 1 : ariaTab ? 2 : 3;
      scored.push({ el, score });
    }
    scored.sort((a, b) => a.score - b.score);
    return scored[0]?.el || null;
  }
  function sidebarOpen() {
    const tab = findApprovalTab();
    if (tab?.getAttribute("aria-expanded") === "true") return true;
    return [...document.querySelectorAll(SIDEBAR)].some((node) => {
      if (node.closest(OWN) || !isVisible(node)) return false;
      const rect = node.getBoundingClientRect?.();
      const rightSide = rect && rect.width > 0 && rect.left >= window.innerWidth / 2;
      return Boolean(rightSide || node.querySelector('[role="tab"]') || node.getAttribute("role") === "tabpanel" || node.getAttribute("role") === "complementary"
        || /sidebar|검토|승인/i.test(`${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-testid") || ""} ${node.className || ""}`));
    });
  }
  function captureSidebar() {
    return { open: sidebarOpen(), selected: selectedTab(), approvalTab: findApprovalTab() };
  }
  function restoreSidebar(original, openedByUs, switchedTab) {
    try {
      if (!original.open && openedByUs) {
        const closer = actionElements(document).filter(isVisible)
          .find((el) => /^(닫기|close)$/i.test(labelOf(el)) || /닫기|close/i.test(el.getAttribute("aria-label") || ""));
        if (closer) { closer.click(); return; }
        const tab = findApprovalTab() || original.approvalTab;
        if (tab?.isConnected && (tab.getAttribute("aria-expanded") === "true" || isSelected(tab))) tab.click();
        return;
      }
      if (original.open && switchedTab && original.selected?.isConnected && !isSelected(original.selected)) {
        original.selected.click();
      }
    } catch {}
  }
  function allowButtons() {
    return actionElements(document).filter((el) => isVisible(el) && ALLOW.test(labelOf(el)));
  }
  function allowInSidebar() {
    return allowButtons().some((el) => el.closest(SIDEBAR));
  }
  function clickItems(items) {
    let clicked = 0;
    for (const item of items) {
      const signature = item.signature;
      if (alwaysAcceptedCards.has(signature) || item.button.dataset.museToolsAlwaysAcceptedCard === "1") continue;
      if (processed.has(signature) && Date.now() - processed.get(signature) < 30000) continue;
      const sender = signature.slice(0, 40);
      const fileName = fileNameOf(signature);
      if (fileName && DANGEROUS_EXT.test(fileName)) { processed.set(signature, Date.now()); record(`건너뜀(위험 형식): ${sender} · ${fileName}`); continue; }
      if (item.button.disabled || item.button.getAttribute("aria-disabled") === "true") continue;
      window.__museToolsPriorityAt = Date.now();
      processed.set(signature, Date.now());
      record(`수락 클릭: ${sender} · ${fileName}`);
      item.button.click();
      item.button.disabled = true;
      clicked += 1;
      window.__museToolsPriorityAt = Date.now();
      record(`처리 완료: ${sender} · ${fileName}`);
    }
    return clicked;
  }
  async function scan() {
    scanTimer = null;
    if (!enabled || globalPaused || processing) return;
    processing = true;
    const hideFloating = (hide) => { for (const id of ["muse-tools-approval-panel", "mainmuse-nudge-panel", "muse-tools-usage-circle"]) { const n = document.getElementById(id); if (n) n.style.visibility = hide ? "hidden" : ""; } };
    try {
      // 입력 중이어도 미루지 않는다. 창이 비활성이어도 코드로만 누른다.
      // 검토 배너는 종류를 가리지 않고 무조건 눌러 검토 화면을 연다. 배너 클릭은 승인이 아니다.
      // 화면 안 허용·수락은 아래 기존 규칙으로 판별한다.
      const banner = findReviewBanner();
      const bannerKey = banner ? clean(banner.textContent || "") : null;
      const bannerIsNew = Boolean(banner) && bannerKey !== lastBannerKey;
      lastBannerKey = bannerKey;
      let items = collectItems();
      if (!bannerIsNew && items.length) {
        hideFloating(true);
        await expandMenuAndAlways();
        items = collectItems();
        if (items.length) clickItems(items);
        return;
      }
      if (!bannerIsNew && allowInSidebar()) return;
      if (banner && !bannerIsNew) return;
      const attemptKey = banner ? null : `tab:${location.pathname}`;
      if (attemptKey && attemptedKey === attemptKey) return;
      if (attemptKey) attemptedKey = attemptKey;
      const original = captureSidebar();
      const allowBefore = new Set(allowButtons());
      let openedByUs = false;
      let switchedTab = false;
      // 배너를 눌러 사이드바만 열리고 다른 탭이 선택된 상태면 승인 탭으로 바꿔야 수락 버튼이 보인다.
      const triedApprovalTabs = new Set();
      const ensureApprovalTab = () => {
        if (collectItems().length || allowInSidebar()) return false;
        const tab = findApprovalTab();
        if (!tab || triedApprovalTabs.has(tab)) return false;
        if (isSelected(tab)) return false;
        // 다른 탭이 선택된 게 아니면, 펼쳐진 승인 패널을 토글로 닫지 않는다.
        const current = selectedTab();
        if (tab.getAttribute("aria-expanded") === "true" && (!current || current === tab)) return false;
        triedApprovalTabs.add(tab);
        tab.click();
        if (original.open && original.selected && original.selected !== tab) switchedTab = true;
        record("다른 탭이 열려 있어 승인 탭으로 전환");
        return true;
      };
      try {
        if (banner) {
          (banner.closest("button,[role=button]") || banner).click();
        } else {
          const tab = findApprovalTab();
          if (!tab) { record("승인 탭을 찾지 못해 자동으로 열지 않음"); return; }
          const current = selectedTab();
          const alreadyThere = original.open && (isSelected(tab) || (tab.getAttribute("aria-expanded") === "true" && (!current || current === tab)));
          if (!alreadyThere) { triedApprovalTabs.add(tab); tab.click(); if (original.open && original.selected && original.selected !== tab) switchedTab = true; }
        }
        await wait(300);
        openedByUs = !original.open && sidebarOpen();
        hideFloating(true);
        for (let i = 0; i < 10; i += 1) {
          items = collectItems();
          if (items.length || allowInSidebar() || allowButtons().some((el) => !allowBefore.has(el))) break;
          if (ensureApprovalTab()) { await wait(300); continue; }
          await wait(300);
        }
        await expandMenuAndAlways();
        items = collectItems();
        if (items.length) {
          clickItems(items);
          return;
        }
        const newAllow = () => allowButtons().some((el) => !allowBefore.has(el)) || allowInSidebar();
        if (newAllow()) {
          for (let i = 0; i < 10 && newAllow(); i += 1) await wait(300);
          items = collectItems();
          if (items.length) clickItems(items);
          return;
        }
        record("수락할 파일이 없어 그대로 둠, 다시 열지 않음");
      } finally {
        restoreSidebar(original, openedByUs, switchedTab);
      }
    } finally {
      hideFloating(false);
      processing = false;
    }
  }
  function collectItems() {
    const items = [];
    for (const button of actionElements(document).filter((el) => ACCEPT.test(labelOf(el)) && !/Always Access|항상\s*수락/i.test(labelOf(el)) && el.dataset.museToolsAlwaysAccessClicked !== "1" && el.dataset.museToolsAlwaysAcceptedCard !== "1" && isVisible(el))) {
      const found = findFileContainer(button);
      if (!found) { const signature = clean(button.closest("aside,[role=dialog],[role=complementary]")?.innerText || labelOf(button)).slice(0, 1200); if (!alwaysAcceptedCards.has(signature)) items.push({ button, signature }); continue; }
      if (found.node.dataset.museToolsAlwaysAcceptedCard === "1") continue;
      const acceptButton = found.controls.find((c) => ACCEPT.test(labelOf(c)) && !/Always Access|항상\s*수락/i.test(labelOf(c)) && c.dataset.museToolsAlwaysAccessClicked !== "1" && c.dataset.museToolsAlwaysAcceptedCard !== "1");
      if (!acceptButton) continue;
      const signature = clean(found.node.innerText).slice(0, 1200);
      if (alwaysAcceptedCards.has(signature)) continue;
      items.push({ button: acceptButton, signature });
    }
    return items;
  }
  function scheduleScan() {
    if (!findReviewBanner()) lastBannerKey = null;
    if (scanTimer) return;
    scanTimer = setTimeout(scan, 300);
  }
  safeStorageGet({ museToolsFileAcceptEnabled: true, museToolsGlobalPaused: false, museToolsFileHistory: [] }, (stored) => {
    enabled = Boolean(stored.museToolsFileAcceptEnabled);
    globalPaused = Boolean(stored.museToolsGlobalPaused);
    history = Array.isArray(stored.museToolsFileHistory) ? stored.museToolsFileHistory : [];
    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    window.addEventListener("focus", scheduleScan);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleScan(); });
    scheduleScan(); setInterval(scheduleScan, 3000);
  });
  safeOnChanged((changes, area) => {
    if (area !== "local") return;
    if (changes.museToolsGlobalPaused) globalPaused = Boolean(changes.museToolsGlobalPaused.newValue);
    if (changes.museToolsFileAcceptEnabled) enabled = Boolean(changes.museToolsFileAcceptEnabled.newValue);
    if (changes.museToolsFileHistory) history = changes.museToolsFileHistory.newValue || [];
    if (enabled && !globalPaused) scheduleScan();
  });
})();
