(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  const safeOnMessage = (fn) => { try { chrome.runtime.onMessage.addListener(fn); } catch {} };
  const SIMPLE_APPROVE = /^(승인|허용|수락|동의|allow|approve|accept|agree)(?:하기|해요)?(?:\b|\s|[:,：]|$)/i;
  const SOFT_APPROVE = /^(확인|계속|적용|저장|confirm|continue|apply|save)(?:하기|해요)?(?:\b|\s|[:,：]|$)/i;
  const CANCEL = /^(거부|거절|취소|아니요|deny|reject|cancel|decline)(?:하기|해요)?(?:\b|\s|[:,：]|$)/i;
  const BLOCKED = /(구매|결제|발송|전송|삭제|공유|purchase|pay|send|delete|share)/i;
  let enabled = false;
  let fileAcceptEnabled = false;
  let learnedLabels = {};
  let unknownLabels = [];
  let globalPaused = false;
  let history = [];
  let scanTimer = null;
  let panel;
  let panelPosition = null;
  let panelCollapsed = true;
  const processed = new Map();

  const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
  const actionElements = (root) => [...root.querySelectorAll("button,[role='button'],input[type='button'],input[type='submit']")].filter((el) => !el.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle,#muse-tools-approval-panel,#mainmuse-nudge-panel"));
  const labelOf = (element) => clean(element.innerText || element.textContent || element.getAttribute("aria-label") || element.value || element.title);
  const isVisible = (element) => Boolean(element.getClientRects().length) && getComputedStyle(element).visibility !== "hidden";
  const isApproveLabel = (label) => SIMPLE_APPROVE.test(label) || Boolean(learnedLabels[label])
    || /^(?:이\s*사이트에\s*대해\s*허용|항상\s*허용|always\s+allow|allow\s+for\s+this\s+site)(?:하기)?(?:\b|\s|$)/i.test(label)
    || /^(?:이\s*작업에\s*대해\s*허용|allow\s+for\s+this\s+task)(?:하기)?(?:\b|\s|$)/i.test(label)
    || /^(?:이번(?:에)?\s*)?한\s*번만\s*(?:허용|allow)(?:하기)?(?:\b|\s|$)/i.test(label);
  const approvalRank = (label) => /이\s*사이트에\s*대해\s*허용|항상\s*허용|always\s+allow|allow\s+for\s+this\s+site/i.test(label) ? 0
    : /이\s*작업에\s*대해\s*허용|allow\s+for\s+this\s+task/i.test(label) ? 1
    : /한\s*번만\s*(?:허용|allow)/i.test(label) ? 2 : 3;

  function applyPanelPosition() {
    if (!panel || !Number.isFinite(panelPosition)) return;
    const maxTop = Math.max(0, innerHeight - panel.offsetHeight);
    let top = Math.min(Math.max(0, panelPosition), maxTop);
    const other = document.querySelector("#mainmuse-nudge-panel");
    if (other?.isConnected) {
      const otherRect = other.getBoundingClientRect();
      if (top < otherRect.bottom && top + panel.offsetHeight > otherRect.top) {
        const alternatives = [otherRect.top - panel.offsetHeight, otherRect.bottom]
          .filter((candidate) => candidate >= 0 && candidate <= maxTop);
        if (alternatives.length) top = alternatives.sort((a, b) => Math.abs(a - top) - Math.abs(b - top))[0];
      }
    }
    panel.style.right = "14px";
    panel.style.top = `${top}px`;
    panel.style.bottom = "auto";
    panel.style.left = "auto";
    panelPosition = top;
  }

  function setPanelCollapsed(collapsed) {
    panelCollapsed = true;
    try { sessionStorage.setItem("museToolsApprovalPanelCollapsed", collapsed ? "1" : "0"); } catch {}
    renderPanel();
  }

  function makeDraggable(handle) {
    handle.style.cssText += ";cursor:grab;user-select:none";
    handle.title = "끌어서 위아래로 이동";
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const originTop = panel.getBoundingClientRect().top;
      const startY = event.clientY;
      const pointerId = event.pointerId;
      handle.style.cursor = "grabbing";
      panel.style.top = `${originTop}px`;
      panel.style.right = "14px";
      panel.style.bottom = "auto";
      panel.style.left = "auto";
      let dragged = false;
      const move = (moveEvent) => {
        if (Math.abs(moveEvent.clientY - startY) > 4) dragged = true;
        if (moveEvent.pointerId !== pointerId) return;
        panelPosition = Math.min(Math.max(0, originTop + moveEvent.clientY - startY), Math.max(0, innerHeight - panel.offsetHeight));
        applyPanelPosition();
      };
      const finish = (finishEvent) => {
        if (finishEvent.pointerId !== pointerId) return;
        handle.style.cursor = "grab";
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (dragged) handle.dataset.museToolsDragged = "1";
        safeStorageSet({ museToolsApprovalPanelRightTopV2: panelPosition });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      event.preventDefault();
    });
  }

  function ensurePanel() {
    const existing = document.querySelectorAll("#muse-tools-approval-panel");
    if (existing.length > 1) [...existing].slice(1).forEach((node) => node.remove());
    if (existing.length === 1) { panel = existing[0]; return; }
    if (panel?.isConnected) return;
    panel = document.createElement("aside");
    panel.id = "muse-tools-approval-panel";
    panel.style.cssText = "position:fixed;right:14px;bottom:70px;z-index:2147483647;width:230px;max-height:170px;overflow:hidden;padding:9px 11px;border:1px solid #665b74;border-radius:10px;background:rgba(30,27,34,.94);color:#f4eff9;font:12px/1.4 system-ui,sans-serif;box-shadow:0 3px 14px #0005;pointer-events:auto";
    document.documentElement.appendChild(panel);
    applyPanelPosition();
    renderPanel();
  }


  function createSwitch(label, on, title, onClick) {
    const row = document.createElement("button");
    row.type = "button";
    row.setAttribute("role", "switch");
    row.setAttribute("aria-checked", String(Boolean(on)));
    row.title = title;
    row.style.cssText = "display:flex;align-items:center;gap:7px;width:100%;padding:3px 2px;border:0;background:transparent;color:#fff;font:11px system-ui,sans-serif;cursor:pointer;text-align:left";
    const text = document.createElement("span");
    text.style.cssText = "flex:1;min-width:0";
    text.textContent = label;
    const track = document.createElement("span");
    track.style.cssText = `position:relative;flex:none;width:36px;height:20px;border-radius:999px;background:${on ? "#7b5ea7" : "#4a4a4a"};transition:background .15s`;
    const knob = document.createElement("span");
    knob.style.cssText = `position:absolute;top:2px;${on ? "right:2px" : "left:2px"};width:16px;height:16px;border-radius:50%;background:#fff`;
    track.appendChild(knob);
    row.append(text, track);
    row.addEventListener("click", onClick);
    return row;
  }

  function renderPanel() {
    if (!panel?.isConnected) return;
    panel.replaceChildren();
    panel.style.display = "none"; panel.style.width = panelCollapsed ? "44px" : "230px";
    panel.style.maxHeight = panelCollapsed ? "44px" : "170px";
    panel.style.padding = panelCollapsed ? "2px" : "9px 11px";
    panel.style.borderRadius = panelCollapsed ? "999px" : "10px";
    panel.style.overflow = panelCollapsed ? "hidden" : "auto";
    if (panelCollapsed) {
      const expand = document.createElement("button");
      expand.type = "button";
      expand.textContent = "승인";
      expand.title = `Muse 승인 자동 ${enabled ? "켜짐" : "꺼짐"} · 눌러 펼치기`;
      expand.setAttribute("aria-label", expand.title);
      expand.style.cssText = `width:40px;height:40px;border:0;border-radius:50%;background:${enabled ? "#4b3a58" : "#3a3a3a"};color:#fff;font:11px system-ui,sans-serif;cursor:pointer`;
      expand.title = "승인 자동 상태 (설정은 확장 프로그램 팝업)";
      makeDraggable(expand);
      expand.title += " · 끌어서 위아래로 이동";
      panel.appendChild(expand);
      if (Number.isFinite(panelPosition)) applyPanelPosition();
      return;
    }
    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:6px";
    const title = document.createElement("div");
    title.style.cssText = "flex:1;min-width:0;font-weight:700";
    title.textContent = `⋮⋮ Muse 승인 자동 · ${globalPaused ? "전체 일시정지" : enabled ? "켜짐" : "꺼짐"}`;
    makeDraggable(title);
    const collapse = document.createElement("button");
    collapse.type = "button";
    collapse.textContent = "−";
    collapse.title = "작은 아이콘으로 접기";
    collapse.style.cssText = "border:1px solid #756780;border-radius:5px;background:#332d38;color:#fff;width:24px;height:22px;cursor:pointer";
    collapse.addEventListener("click", () => setPanelCollapsed(true));
    header.append(title, collapse);
    panel.appendChild(header);
    panel.appendChild(createSwitch("승인 자동", enabled, "승인 자동 클릭을 켜거나 끕니다.", () => safeStorageSet({ museToolsApprovalEnabled: !enabled })));
    panel.appendChild(createSwitch("전체 자동화", !globalPaused, "현재 Chrome 프로필의 메인·일반 깨우기와 승인 자동을 함께 멈추거나 다시 켭니다.", () => safeStorageSet({ museToolsGlobalPaused: !globalPaused })));
    panel.appendChild(createSwitch("파일 수락 자동", fileAcceptEnabled, "가족 뮤즈가 보낸 파일만 자동으로 수락합니다. 실행 파일 등 위험 형식은 제외합니다.", () => safeStorageSet({ museToolsFileAcceptEnabled: !fileAcceptEnabled })));
    for (const label of unknownLabels.slice(0, 3)) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:4px;align-items:center;margin-bottom:4px";
      const text = document.createElement("span");
      text.style.cssText = "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
      text.textContent = `모르는 버튼: ${label}`;
      const yes = document.createElement("button");
      yes.type = "button"; yes.textContent = "허용 쪽";
      yes.style.cssText = "padding:2px 6px;border:1px solid #89749b;border-radius:5px;background:#4b3a58;color:#fff;font:10px system-ui,sans-serif;cursor:pointer";
      yes.addEventListener("click", () => {
        learnedLabels = { ...learnedLabels, [label]: true };
        unknownLabels = unknownLabels.filter((item) => item !== label);
        safeStorageSet({ museToolsLearnedLabels: learnedLabels, museToolsUnknownLabels: unknownLabels });
      });
      const no = document.createElement("button");
      no.type = "button"; no.textContent = "무시";
      no.style.cssText = yes.style.cssText;
      no.addEventListener("click", () => {
        unknownLabels = unknownLabels.filter((item) => item !== label);
        safeStorageSet({ museToolsUnknownLabels: unknownLabels });
      });
      row.append(text, yes, no);
      panel.appendChild(row);
    }
    const recent = history.slice(-3).reverse();
    if (!recent.length) {
      const line = document.createElement("div");
      line.style.opacity = ".75";
      line.textContent = "승인·허용 기록이 여기에 표시됩니다.";
      panel.appendChild(line);
      if (Number.isFinite(panelPosition)) applyPanelPosition();
      return;
    }
    for (const item of recent) {
      const line = document.createElement("div");
      line.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85";
      line.textContent = `${new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${item.text}`;
      panel.appendChild(line);
    }
    if (Number.isFinite(panelPosition)) applyPanelPosition();
  }

  function findApprovalContainer(button) {
    let node = button.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 9; depth += 1, node = node.parentElement) {
      const controls = actionElements(node).filter(isVisible);
      const labels = controls.map(labelOf);
      if (labels.some(isApproveLabel) && labels.some((label) => CANCEL.test(label))) return { node, controls };
      if (clean(node.innerText).length > 1400) break;
    }
    return null;
  }

  function recordApproval(summary) {
    history = [...history, { at: Date.now(), text: summary }].slice(-30);
    safeStorageSet({ museToolsApprovalHistory: history });
    renderPanel();
  }

  async function scan() {
    scanTimer = null;
    if (!enabled || globalPaused) return;
    if (window.__museToolsUsageReading) { scheduleScan(); return; }
    for (const button of actionElements(document).filter(isVisible)) {
      const label = labelOf(button);
      if (!label || label.length > 30 || isApproveLabel(label) || CANCEL.test(label)) continue;
      let node = button.parentElement;
      for (let depth = 0; node && node !== document.body && depth < 6; depth += 1, node = node.parentElement) {
        const labels = actionElements(node).filter(isVisible).map(labelOf);
        if (labels.some((item) => CANCEL.test(item)) && clean(node.innerText).length <= 1400) {
          if (!unknownLabels.includes(label)) {
            unknownLabels = [...unknownLabels, label].slice(-20);
            safeStorageSet({ museToolsUnknownLabels: unknownLabels });
            recordApproval(`모르는 버튼이라 자동으로 누르지 않음: ${label}`);
            renderPanel();
          }
          break;
        }
      }
    }
    for (const button of actionElements(document).filter((item) => isApproveLabel(labelOf(item)) && isVisible(item))) {
      const found = findApprovalContainer(button);
      if (!found || found.node.dataset.museToolsAutoApprovedAt) continue;
      const approveButton = found.controls
        .filter((control) => isApproveLabel(labelOf(control)))
        .sort((a, b) => approvalRank(labelOf(a)) - approvalRank(labelOf(b)))[0];
      if (!approveButton || approveButton.disabled || approveButton.getAttribute("aria-disabled") === "true") continue;
      const signature = clean(found.node.innerText).slice(0, 1200);
      // 카드 제목이 버튼 묶음 밖에 있어도 차단 검사에 포함한다: 조상 몇 단계의 글까지 본다.
      let cardText = signature;
      for (let node = found.node.parentElement, depth = 0; node && node !== document.body && depth < 4; depth += 1, node = node.parentElement) {
        const text = clean(node.innerText);
        if (text.length > 2400) break;
        cardText = text;
      }
      if (!signature || (processed.has(signature) && Date.now() - processed.get(signature) < 30000)) continue;
      const isMuseButton = ((/^허용:/.test(labelOf(approveButton)) && found.controls.some((c) => /^거부:/.test(labelOf(c)))) || (/^허용$/.test(labelOf(approveButton)) && found.controls.some((c) => /^(거부|취소)$/.test(labelOf(c)))));
      if (!signature.trim()) { recordApproval("판단 불가: 카드 제목·본문 없음"); continue; }
      if (BLOCKED.test(cardText)) { processed.set(signature, Date.now()); recordApproval(`자동으로 누르지 않음(구매·결제·발송·전송·삭제·공유 차단, 카드 제목 포함 검사): ${cardText.slice(0, 95)}`); continue; }
      const chosenLabel = labelOf(approveButton);
      const choiceType = approvalRank(chosenLabel) === 0 ? "이 사이트에 대해 허용/항상 허용"
        : approvalRank(chosenLabel) === 1 ? "이 작업에 대해 허용"
        : approvalRank(chosenLabel) === 2 ? "한 번만 허용" : "허용";
      recordApproval(`${choiceType} 클릭 [${chosenLabel}]: ${signature.slice(0, 95) || "승인 카드"}`);
      window.__museToolsPriorityAt = Date.now();
      // 창을 앞으로 올리지 않고 코드로만 한 번 누른다. 전송되지 않아도 그대로 두고 재시도하지 않는다.
      processed.set(signature, Date.now());
      found.node.dataset.museToolsAutoApprovedAt = String(Date.now());
      try { approveButton.click(); } catch {}
      window.__museToolsPriorityAt = Date.now();
    }
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(scan, 200);
  }

  window.addEventListener("muse-tools-usage-done", scheduleScan);
  safeStorageGet({ museToolsApprovalEnabled: true, museToolsFileAcceptEnabled: true, museToolsLearnedLabels: {}, museToolsUnknownLabels: [], museToolsGlobalPaused: false, museToolsApprovalHistory: [], museToolsApprovalPanelRightTopV2: null }, (stored) => {
    enabled = Boolean(stored.museToolsApprovalEnabled);
    fileAcceptEnabled = Boolean(stored.museToolsFileAcceptEnabled);
    learnedLabels = stored.museToolsLearnedLabels || {};
    unknownLabels = Array.isArray(stored.museToolsUnknownLabels) ? stored.museToolsUnknownLabels : [];
    globalPaused = Boolean(stored.museToolsGlobalPaused);
    history = Array.isArray(stored.museToolsApprovalHistory) ? stored.museToolsApprovalHistory : [];
    panelPosition = stored.museToolsApprovalPanelRightTopV2;
    ensurePanel();
    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    scheduleScan();
    setInterval(scheduleScan, 3000);
  });

  safeOnChanged((changes, area) => {
    if (area !== "local") return;
    if (changes.museToolsGlobalPaused) globalPaused = Boolean(changes.museToolsGlobalPaused.newValue);
    if (changes.museToolsApprovalEnabled) enabled = Boolean(changes.museToolsApprovalEnabled.newValue);
    if (changes.museToolsFileAcceptEnabled) fileAcceptEnabled = Boolean(changes.museToolsFileAcceptEnabled.newValue);
    if (changes.museToolsLearnedLabels) learnedLabels = changes.museToolsLearnedLabels.newValue || {};
    if (changes.museToolsUnknownLabels) unknownLabels = changes.museToolsUnknownLabels.newValue || [];
    if (changes.museToolsApprovalHistory) history = changes.museToolsApprovalHistory.newValue || [];
    if (changes.museToolsApprovalPanelRightTopV2) panelPosition = changes.museToolsApprovalPanelRightTopV2.newValue;
    renderPanel();
    if (enabled && !globalPaused) scheduleScan();
  });
})();
