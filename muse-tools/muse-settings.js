(() => {
  const safeStorageGet = (...args) => { const cb = typeof args.at(-1) === "function"; try { const r = chrome.storage.local.get(...args); if (r && typeof r.catch === "function") return cb ? r.catch(() => undefined) : r; return r; } catch (e) { return cb ? undefined : Promise.reject(e); } };
  const safeStorageSet = (...args) => { try { const r = chrome.storage.local.set(...args); if (r && typeof r.catch === "function") return r.catch(() => undefined); return r; } catch { return Promise.resolve(); } };
  // 확장 교체 뒤 끊긴 옛 코드에서는 메시지가 실패해도 오류를 내지 않고 조용히 멈춘다.
  // 뒷단 응답을 콜백으로 받아, 응답이 없으면 이유까지 돌려준다.
  // (약속 방식만 쓰면 응답이 끊겼을 때 이유 없이 비어 표가 연결 실패로만 보였다.)
  const safeSendMessage = (message) => new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    try {
      const r = chrome.runtime.sendMessage(message, (res) => {
        let err = null;
        try { err = chrome.runtime.lastError; } catch (e) { err = e; }
        if (err) { done({ ok: false, reason: "no-response", detail: err.message || String(err) }); return; }
        if (res === undefined) { done({ ok: false, reason: "no-response", detail: "뒷단이 응답 없이 끝남" }); return; }
        done(res);
      });
      if (r && typeof r.catch === "function") r.catch((e) => done({ ok: false, reason: "no-response", detail: e?.message || String(e) }));
    } catch (e) { done({ ok: false, reason: "no-response", detail: e?.message || String(e) }); }
    setTimeout(() => done({ ok: false, reason: "no-response", detail: "뒷단 응답 15초 시간 초과" }), 15000);
  });
  const safeOnChanged = (fn) => { try { chrome.storage.onChanged.addListener(fn); } catch {} };
  const safeOnMessage = (fn) => { try { chrome.runtime.onMessage.addListener(fn); } catch {} };
  if (window.__museToolsSettings) return;
  window.__museToolsSettings = true;

  const DEFAULTS = {
    museToolsGlobalPaused: false,
    museToolsAutoAcceptEnabled: null,
    museToolsApprovalEnabled: true,
    museToolsFileAcceptEnabled: true,
    museToolsUsageSendEnabled: true,
    museToolsUsageFailLimit: 3,
    museToolsUsageRetryMinutes: 30,
    museToolsUsageFailCount: 0,
    museToolsUsageAutoOff: false,
    museToolsNoticeUrl: "",
    museToolsSettingsPanelPos: null,
    museToolsUsageServer: "",
    mainMuseNudgeEnabled: false,
    mainMuseIdleMinutes: 10,
    mainMuseNudgeMessage: "",
    mainMuseNudgeRoom: "",
    generalMuseNudgeEnabled: false,
    generalMuseIdleMinutes: 10,
    generalMuseNudgeMessage: "",
    generalMuseNudgeRooms: [],
    generalMuseNudgeRoom: "",
    museToolsApprovalHistory: [],
    museToolsFileHistory: []
  };
  const currentRoomId = () => `${location.pathname}${location.search}${location.hash}`;
  const clean = (v) => (v || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => Boolean(el?.getClientRects().length) &&
    getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";

  // 기본 서버 주소는 IP 주소다. 예전에 저장된 center 주소는 IP 주소로 바꿔 쓴다.
  const normalizeUsageServer = (v) => (v || "").trim().replace(/\/$/, "") === "http://center:18090" ? "http://100.90.0.1:18090" : (v || "").trim();

  const gear = document.createElement("button");
  gear.type = "button";
  gear.id = "muse-tools-settings-button";
  gear.title = "뮤즈 도구 설정";
  gear.setAttribute("aria-label", "뮤즈 도구 설정");
  gear.style.cssText = "width:44px;height:44px;border:0;border-radius:50%;background:transparent;color:#eee;display:grid;place-items:center;cursor:pointer;padding:0;z-index:2147483647";
  gear.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';
  document.documentElement.appendChild(gear);
  let iconDivider = document.createElement("div");
  iconDivider.id = "muse-tools-icon-divider";
  iconDivider.style.cssText = "width:28px;height:1px;background:#555;margin:4px auto;flex:none";
  let iconDividerCloneSignature = "";
  // 기본 구분선을 그대로 복사해 우리 자리에 쓴다. 색·여백은 직접 정하지 않는다.
  function refreshIconDivider() {
    const source = document.querySelector('[data-testid="hatch-spaces-dock-divider"]');
    if (!source || source === iconDivider || source.closest("#muse-tools-settings-panel")) return;
    const signature = source.outerHTML;
    if (signature === iconDividerCloneSignature && iconDivider.dataset.museToolsDividerClone === "1") return;
    const clone = source.cloneNode(true);
    clone.removeAttribute("data-testid");
    clone.id = "muse-tools-icon-divider";
    clone.dataset.museToolsDividerClone = "1";
    if (iconDivider.isConnected) iconDivider.replaceWith(clone);
    iconDivider = clone;
    iconDividerCloneSignature = signature;
  }

  let savedCircle = null;
  function attachUsageCircle() {
    const circle = document.getElementById("muse-tools-usage-circle") || savedCircle;
    if (circle) savedCircle = circle;
    return circle;
  }

  function findPlusButton() {
    const candidates = [...document.querySelectorAll("button,a,[role='button']")]
      .filter((el) => !el.closest("#muse-tools-settings-panel"))
      .filter(isVisible)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.left < 90 && r.bottom < innerHeight - 120 && r.width >= 16 && r.width <= 90 && r.height >= 16 && r.height <= 90;
      });
    const label = (el) => clean([el.innerText, el.getAttribute("aria-label"), el.title,
      el.getAttribute("data-testid")].filter(Boolean).join(" "));
    return candidates.find((el) => label(el) === "+" || /새 채팅|새 대화|new chat|new conversation|채팅 추가|대화 추가/i.test(label(el)))
      || candidates.find((el) => {
        const svg = el.querySelector("svg");
        if (!svg) return false;
        const html = svg.innerHTML.replace(/\s+/g, "");
        // lucide plus 계열: 세로선+가로선
        return /M12 5v14M5 12h14|M12 4v16M4 12h16|M12 6v12M6 12h12|M12 3v18M3 12h18|M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z/.test(html) || (svg.querySelectorAll('path,line').length >= 2 && /plus/i.test(svg.getAttribute('class') || ''));
      })
      || null;
  }

  function placeIcons() {
    refreshIconDivider();
    const dock = document.querySelector('[data-hatch-dock-primary-list]');
    const chat = document.querySelector('[data-testid="hatch-nav-chat"]') || document.querySelector('[data-hatch-system-lottie-poster="SystemChat"]')?.closest('a');
    const circle = attachUsageCircle();
    // 목록(dock)은 my-auto라 세로 가운데에 있다. 그 안에 넣으면 아이콘도 가운데로 내려간다.
    // 목록 밖 위쪽, 목록 바로 앞에 동그라미·설정·구분선 순서로 넣어 제일 위에 둔다.
    let parent = null;
    let anchor = null;
    if (dock?.parentElement) {
      parent = dock.parentElement;
      anchor = dock;
    } else if (chat?.parentElement) {
      parent = chat.parentElement;
      anchor = chat;
    }
    if (!parent) return;
    gear.style.position = "static"; gear.style.width = "44px"; gear.style.height = "44px"; gear.style.minWidth = "44px"; gear.style.minHeight = "44px"; gear.style.display = "grid"; gear.style.placeItems = "center"; gear.style.background = "transparent"; gear.style.margin = "6px auto"; gear.style.flex = "none"; gear.style.visibility = "visible"; gear.style.opacity = "1"; gear.style.alignSelf = "center";
    if (circle) { circle.style.position = "relative"; circle.style.left = "auto"; circle.style.bottom = "auto"; circle.style.width = "28px"; circle.style.height = "28px"; circle.style.minWidth = "28px"; circle.style.minHeight = "28px"; circle.style.margin = "14px auto"; circle.style.alignSelf = "center"; circle.style.display = "flex"; circle.style.flex = "none"; circle.style.visibility = "visible"; circle.style.opacity = "1"; circle.style.boxSizing = "border-box"; circle.style.border = "1.75px solid #ddd"; }
    if (iconDivider.dataset.museToolsDividerClone !== "1") {
      iconDivider.style.position = "static"; iconDivider.style.flex = "none"; iconDivider.style.visibility = "visible"; iconDivider.style.opacity = "1"; iconDivider.style.alignSelf = "center";
    }
    const order = [circle, gear, iconDivider].filter(Boolean);
    const anchorIndex = anchor ? [...parent.children].indexOf(anchor) : parent.children.length;
    const inPlace = order.every((node, i) => parent.children[anchorIndex - order.length + i] === node);
    if (!inPlace) {
      for (const node of order) parent.insertBefore(node, anchor);
    }
  }

  // 플로팅 설정 화면
  let panel = null;
  let overlapTimer = null;

  function closePanel() {
    if (overlapTimer) { clearInterval(overlapTimer); overlapTimer = null; }
    panel?.remove();
    panel = null;
  }

  function checkOverlap() {
    if (!panel?.isConnected) return;
    const pr = panel.getBoundingClientRect();
    const clash = [...document.querySelectorAll("button,[role='button']")]
      .filter((el) => !el.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle"))
      .filter(isVisible)
      .filter((el) => /^(허용|거부|수락|거절|accept|decline|reject)$/i.test(clean(el.innerText || el.getAttribute("aria-label"))))
      .some((el) => {
        const r = el.getBoundingClientRect();
        return r.left < pr.right && r.right > pr.left && r.top < pr.bottom && r.bottom > pr.top;
      });
    if (clash) { panel.style.left = "76px"; } // 겹쳐도 닫지 않고 비킨다
  }

  const el = (tag, style, text) => {
    const node = document.createElement(tag);
    if (style) node.style.cssText = style;
    if (text != null) node.textContent = text;
    return node;
  };

  function switchRow(label, checked, onChange) {
    let on = Boolean(checked);
    const row = el("button", "display:flex;align-items:center;gap:8px;width:100%;padding:5px 0;border:0;background:transparent;color:#eee;cursor:pointer;font-size:13px;text-align:left");
    row.type = "button"; row.setAttribute("role", "switch"); row.setAttribute("aria-checked", String(on));
    const track = el("span", "width:36px;height:20px;border-radius:999px;position:relative;flex:none;background:" + (on ? "#7b5ea7" : "#4a4a4a"));
    const knob = el("span", "position:absolute;top:2px;width:16px;height:16px;border-radius:50%;background:#fff;left:" + (on ? "18px" : "2px"));
    track.appendChild(knob);
    track.style.marginLeft = "auto"; row.append(el("span", "flex:1;min-width:0", label), track);
    row.addEventListener("click", () => {
      on = !on; row.setAttribute("aria-checked", String(on));
      track.style.background = on ? "#7b5ea7" : "#4a4a4a"; knob.style.left = on ? "18px" : "2px";
      onChange(on);
    });
    return row;
  }

  function section(title) {
    const box = el("section", "border-top:1px solid #3a3a3a;padding:8px 0 0;margin:8px 0 0");
    if (title) box.appendChild(el("h3", "margin:0 0 4px;font-size:13px;color:#fff", title));
    return box;
  }

  async function openPanel() {
    if (panel && !panel.isConnected) panel = null;
    if (panel) { closePanel(); return; }
    let cfg;
    try { cfg = await safeStorageGet(DEFAULTS); } catch { return; }
    if (!cfg || typeof cfg !== "object") return;
    panel = el("div", "position:fixed;left:76px;bottom:20px;z-index:2147483646;width:440px;min-width:380px;max-width:calc(100vw - 92px);max-height:88vh;overflow:auto;resize:vertical;min-height:220px;box-sizing:border-box;padding:14px 16px;border:1px solid #444;border-radius:14px;background:rgba(24,24,24,.97);color:#eee;font:13px/1.5 system-ui,sans-serif;box-shadow:0 8px 30px #000a");
    panel.id = "muse-tools-settings-panel";
    document.documentElement.appendChild(panel);
    const panelError = el("p", "color:#f99;font-size:12px", "");
    panelError.id = "muse-tools-panel-error";
    window.__museToolsSafeSection = (fn) => { try { fn(); } catch (e) { window.__museToolsPanelError(e); } };
    panel.appendChild(panelError);
    window.__museToolsPanelError = (e) => { panelError.textContent = "오류: " + (e?.name || "Error") + ": " + (e?.message || e); };
    if (cfg.museToolsSettingsPanelPos) { panel.style.left = Math.min(Math.max(0, cfg.museToolsSettingsPanelPos.left), Math.max(0, innerWidth - 380)) + "px"; panel.style.top = Math.min(Math.max(0, cfg.museToolsSettingsPanelPos.top), Math.max(0, innerHeight - 200)) + "px"; panel.style.bottom = "auto"; if (cfg.museToolsSettingsPanelPos.height) { panel.style.height = cfg.museToolsSettingsPanelPos.height + "px"; panel.dataset.savedHeight = cfg.museToolsSettingsPanelPos.height + "px"; } }

    const head = el("div", "display:flex;align-items:center;gap:8px");
    head.append(el("strong", "flex:1;font-size:15px", "뮤즈 도구 설정"));
    head.style.cursor = "move"; head.style.touchAction = "none";
    const minimize = el("button", "border:0;background:transparent;color:#eee;font-size:18px;cursor:pointer;padding:2px 6px", "−");
    minimize.type = "button"; minimize.title = "최소화";
    let minimized = false;
    minimize.addEventListener("click", () => {
      minimized = !minimized;
      if (minimized && maximized) { maximized = false; }
      bodyBox.style.display = minimized ? "none" : ""; maximize.style.display = minimized ? "none" : "";
      minimize.textContent = minimized ? "+" : "−";
      panel.style.height = minimized ? "auto" : (panel.dataset.savedHeight || panel.dataset.prevHeight || "");
      panel.style.minHeight = minimized ? "0" : "220px";
      panel.style.overflow = minimized ? "hidden" : "auto";
    });
    const close = el("button", "border:0;background:transparent;color:#eee;font-size:18px;cursor:pointer;padding:2px 6px", "×");
    close.type = "button";
    close.title = "닫기";
    close.addEventListener("click", closePanel);
    const maximize = el("button", "border:0;background:transparent;color:#eee;font-size:16px;cursor:pointer;padding:2px 6px", "⛶");
    maximize.type = "button"; maximize.title = "최대화";
    let maximized = false;
    maximize.addEventListener("click", () => {
      if (minimized) { minimized = false; bodyBox.style.display = ""; minimize.textContent = "−"; panel.style.minHeight = "220px"; panel.style.overflow = "auto"; }
      maximized = !maximized;
      minimize.style.display = maximized ? "none" : "";
      if (maximized) { panel.dataset.prevHeight = panel.style.height === "auto" ? (panel.dataset.savedHeight || "") : panel.style.height; panel.style.height = "92vh"; }
      else panel.style.height = panel.dataset.prevHeight || panel.dataset.savedHeight || "";
    });
    head.append(minimize, maximize, close);
    const bodyBox = el("div", "");
    head.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      if (maximized) { maximized = false; minimize.style.display = ""; panel.style.height = panel.dataset.prevHeight || panel.dataset.savedHeight || ""; }
      const rect = panel.getBoundingClientRect();
      const dx = event.clientX - rect.left, dy = event.clientY - rect.top;
      const move = (e) => {
        const left = Math.min(Math.max(0, e.clientX - dx), Math.max(0, innerWidth - panel.offsetWidth));
        const top = Math.min(Math.max(0, e.clientY - dy), Math.max(0, innerHeight - panel.offsetHeight));
        panel.style.left = left + "px"; panel.style.top = top + "px"; panel.style.bottom = "auto";
      };
      const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); const r = panel.getBoundingClientRect(); safeStorageSet({ museToolsSettingsPanelPos: { left: r.left, top: r.top, height: maximized ? Number(panel.dataset.savedHeight?.replace("px","")) || panel.offsetHeight : panel.offsetHeight } }); };
      addEventListener("pointermove", move); addEventListener("pointerup", up);
    });
    panel.append(head, bodyBox);

    const status = el("p", "min-height:18px;margin:4px 0;color:#cdbfe0;font-size:12px");
    const say = (text) => { status.textContent = text; };

    bodyBox.appendChild(el("div", "margin:8px 0;border-top:1px solid #3a3a3a"));
    const autoAcceptOn = cfg.museToolsAutoAcceptEnabled != null
      ? Boolean(cfg.museToolsAutoAcceptEnabled)
      : Boolean(cfg.museToolsApprovalEnabled) && Boolean(cfg.museToolsFileAcceptEnabled);
    bodyBox.appendChild(switchRow("자동 수락", autoAcceptOn,
      (on) => safeStorageSet({ museToolsAutoAcceptEnabled: on, museToolsApprovalEnabled: on, museToolsFileAcceptEnabled: on, ...(on ? { museToolsGlobalPaused: false } : {}) })));
    bodyBox.appendChild(el("div", "margin:8px 0;border-top:1px solid #3a3a3a"));
    const noticeBox = el("div", "margin:0");
    noticeBox.appendChild(el("h3", "margin:0 0 4px;font-size:13px;color:#fff", "공지"));
    const noticeInput = document.createElement("input");
    noticeInput.type = "text";
    noticeInput.placeholder = "공지 주소";
    noticeInput.setAttribute("aria-label", "공지 주소");
    noticeInput.value = cfg.museToolsNoticeUrl || "";
    noticeInput.style.cssText = "flex:1;min-width:0;width:auto;box-sizing:border-box;padding:6px;border:1px solid #555;border-radius:6px;background:#222;color:#eee";
    noticeInput.addEventListener("input", () => safeStorageSet({ museToolsNoticeUrl: noticeInput.value.trim() }));
    const noticeButton = el("button", "flex:none;margin:0;padding:5px 12px;border:1px solid #89749b;border-radius:6px;background:#4b3a58;color:#fff;cursor:pointer", "적용");
    noticeButton.type = "button";
    const noticeStatus = el("p", "min-height:18px;margin:2px 0;color:#cdbfe0;font-size:12px");
    noticeButton.addEventListener("click", async () => {
      const url = noticeInput.value.trim();
      safeStorageSet({ museToolsNoticeUrl: url });
      if (!url) { noticeStatus.textContent = "공지 주소를 입력해 주세요."; return; }
      let text;
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error("HTTP " + res.status);
        text = await res.text();
        if (!text.trim()) throw new Error("빈 내용");
      } catch (e) {
        noticeStatus.textContent = "공지를 읽지 못했습니다: " + (e?.message || e);
        return;
      }
      const input = [...document.querySelectorAll("textarea,[contenteditable='true']")]
        .filter((node) => !node.closest("#muse-tools-settings-panel") && node.getClientRects().length)
        .at(-1);
      if (!input) { noticeStatus.textContent = "입력창을 찾지 못했습니다."; return; }
      const current = "value" in input ? input.value : input.innerText;
      if (current.trim()) { noticeStatus.textContent = "입력창이 비어 있지 않아 넣지 않았습니다."; return; }
      input.focus();
      if ("value" in input) {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
        setter ? setter.call(input, text) : input.value = text;
      } else {
        input.textContent = text;
      }
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      noticeStatus.textContent = "";
      setTimeout(() => {
        const send = [...document.querySelectorAll("button,[role='button']")]
          .filter((node) => !node.closest("#muse-tools-settings-panel") && node.getClientRects().length && !node.disabled)
          .find((node) => /전송|보내기|send/i.test([node.innerText, node.getAttribute("aria-label"), node.title].filter(Boolean).join(" ")));
        if (send) send.click();
        else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      }, 300);
    });
    const noticeRow = el("div", "display:flex;align-items:center;gap:6px");
    noticeRow.append(noticeInput, noticeButton);
    noticeBox.append(noticeRow, noticeStatus);
    bodyBox.appendChild(noticeBox);

    // 사용량 전송 + 뮤즈 사용량 표
    const usageBox = section("");
    usageBox.appendChild(switchRow("사용량 전송", cfg.museToolsUsageSendEnabled,
      (on) => safeStorageSet({ museToolsUsageSendEnabled: on, museToolsUsageAutoOff: false, museToolsUsageFailCount: 0 })));
    const retryRow = el("div", "display:flex;align-items:center;gap:6px;margin:6px 0;font-size:12px;color:#bbb");
    const failLimitInput = document.createElement("input");
    failLimitInput.type = "number"; failLimitInput.min = "1"; failLimitInput.max = "99"; failLimitInput.step = "1";
    failLimitInput.value = String(Math.max(1, Number(cfg.museToolsUsageFailLimit) || 3));
    failLimitInput.style.cssText = "width:48px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
    failLimitInput.addEventListener("input", () => { const v = Math.min(99, Math.max(1, Number(failLimitInput.value) || 3)); safeStorageSet({ museToolsUsageFailLimit: v }); });
    const retryMinutesInput = document.createElement("input");
    retryMinutesInput.type = "number"; retryMinutesInput.min = "1"; retryMinutesInput.max = "1440"; retryMinutesInput.step = "1";
    retryMinutesInput.value = String(Math.max(1, Number(cfg.museToolsUsageRetryMinutes) || 30));
    retryMinutesInput.style.cssText = "width:56px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
    retryMinutesInput.addEventListener("input", () => { const v = Math.min(1440, Math.max(1, Number(retryMinutesInput.value) || 30)); safeStorageSet({ museToolsUsageRetryMinutes: v }); });
    retryRow.append(el("span", "", "실패 횟수"), failLimitInput, el("span", "", "회 재시도"), retryMinutesInput, el("span", "", "분"));
    usageBox.appendChild(retryRow);
    usageBox.appendChild(el("label", "display:block;margin:6px 0 3px;font-size:12px;color:#bbb",
      "서버 주소 (비우면 기본 http://100.90.0.1:18090)"));
    const serverInput = document.createElement("input");
    serverInput.type = "text";
    serverInput.placeholder = "http://100.90.0.1:18090";
    serverInput.value = cfg.museToolsUsageServer || "";
    serverInput.style.cssText = "width:100%;box-sizing:border-box;padding:6px;border:1px solid #555;border-radius:6px;background:#222;color:#eee";
    serverInput.addEventListener("change", async () => {
      const value = serverInput.value.trim();
      await safeStorageSet({ museToolsUsageServer: value });
      if (value) {
        try { await chrome.permissions?.request({ origins: [new URL(value).origin + "/*"] }); } catch {}
      }
      loadNames();
    });
    usageBox.appendChild(serverInput);
    const permitButton = el("button", "margin-top:6px;padding:5px 12px;border:1px solid #89749b;border-radius:6px;background:#4b3a58;color:#fff;cursor:pointer", "허락 받기");
    permitButton.type = "button";
    permitButton.addEventListener("click", async () => {
      const value = normalizeUsageServer(serverInput.value.trim()) || "http://100.90.0.1:18090";
      await safeStorageSet({ museToolsUsageServer: serverInput.value.trim() });
      try {
        const res = await safeSendMessage({ type: "muse-tools-request-origin", origin: new URL(value).origin + "/*" });
        say(res?.ok ? "허락을 받았습니다." : "허락을 받지 못했습니다.");
      } catch { say("허락을 받지 못했습니다."); }
      refreshPermitButton();
      loadNames();
    });
    permitButton.style.display = "none";
    usageBox.appendChild(permitButton);
    const refreshPermitButton = async () => {
      const value = normalizeUsageServer(serverInput.value.trim()) || "http://100.90.0.1:18090";
      try {
        const res = await safeSendMessage({ type: "muse-tools-contains-origin", origin: new URL(value).origin + "/*" });
        permitButton.style.display = res?.ok ? "none" : "";
      } catch { permitButton.style.display = ""; }
    };
    serverInput.addEventListener("change", refreshPermitButton);
    // 설정 열자마자 허락 확인: 없으면 허락 받기 버튼 바로, 있으면 숨김.
    refreshPermitButton();
    const namesBox = el("div", "margin-top:10px");
    usageBox.appendChild(namesBox);
    window.__museToolsSafeSection(() => bodyBox.appendChild(usageBox));

    const usageBases = () => {
      const stored = normalizeUsageServer(serverInput.value.trim());
      const bases = [stored, "http://100.90.0.1:18090"].filter(Boolean);
      return [...new Set(bases.map((b) => b.replace(/\/$/, "")))];
    };
    let namesBase = "";
    async function loadNames() {
      namesBox.replaceChildren(el("p", "color:#bbb;font-size:12px", "뮤즈 사용량 불러오는 중…"));
      const failReasons = [];
      const noteReason = (base, reason, detail) => {
        const text = `${base}: ${reason}${detail ? " (" + detail + ")" : ""}`;
        if (!failReasons.includes(text)) failReasons.push(text);
      };
      for (const base of usageBases()) {
        try {
          const res = await safeSendMessage({ type: "muse-tools-usage-names-get", bases: [base] });
          if (!res?.ok) { noteReason(base, res?.reason || "connection", res?.detail); continue; }
          const rawData = res.data;
          const data = rawData?.usage ?? rawData?.names ?? rawData?.items ?? rawData?.rows ?? rawData?.data ?? rawData;
          const normalizeRow = (row) => (row && typeof row === "object" ? row : { value: row });
          const entries = (Array.isArray(data)
            ? data.map((row, index) => [row?.id || row?.address || row?.url || row?.key || row?.name || row?.label || String(index), normalizeRow(row)])
            : Object.entries(data || {}).map(([id, row]) => [id, normalizeRow(row)])).filter(([id]) => id !== "");
          // 빈 응답이면 표를 그리지 않고 다음 주소(기본 주소)로 넘어간다.
          if (!entries.length) {
            const keys = rawData && typeof rawData === "object" ? Object.keys(rawData).join(",") : typeof rawData;
            noteReason(base, "empty", `응답은 왔으나 행 0개, 최상위 항목: ${keys || "없음"}`);
            continue;
          }
          namesBase = res.base || base;
          const table = el("table", "width:100%;border-collapse:collapse;font-size:12px");
          const headRow = document.createElement("tr");
          for (const text of ["사이드 채팅 ID", "사용량", "뮤즈", "리셋일"]) {
            headRow.appendChild(el("th", "text-align:left;border-bottom:1px solid #444;padding:3px 4px;color:#bbb", text));
          }
          table.appendChild(headRow);
          for (const [id, row] of entries) {
            const tr = document.createElement("tr");
            const addr = el("td", "max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:3px 4px;color:#999", id);
            addr.title = id;
            const raw = row?.value ?? row?.usage ?? "";
            const value = el("td", "padding:3px 4px", raw === "" ? "" : String(Number(raw)));
            const nameCell = el("td", "padding:3px 4px");
            const input = document.createElement("input");
            input.value = row?.name || row?.label || "";
            input.dataset.id = id;
            input.style.cssText = "width:90px;box-sizing:border-box;padding:3px 5px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
            nameCell.appendChild(input);
            const reset = el("td", "padding:3px 4px;color:#bbb", row?.resetsAt ? new Date(row.resetsAt).toISOString().slice(0,10) : "");
            tr.append(addr, value, nameCell, reset);
            table.appendChild(tr);
          }
          const save = el("button", "margin-top:8px;padding:5px 12px;border:1px solid #89749b;border-radius:6px;background:#4b3a58;color:#fff;cursor:pointer", "저장");
          save.type = "button";
          save.addEventListener("click", async () => {
            const names = {};
            for (const input of namesBox.querySelectorAll("input[data-id]")) {
              if (input.value.trim()) names[input.dataset.id] = input.value.trim();
            }
            try {
              const res = await safeSendMessage({ type: "muse-tools-usage-names-post", bases: [namesBase || usageBases()[0]], names });
              say(res?.ok ? "이름표를 저장했습니다." : `이름표 저장에 실패했습니다. 이유: ${res?.reason || "연결 실패"}${res?.detail ? " (" + res.detail + ")" : ""}`);
              if (res?.ok) loadNames();
            } catch { say("이름표 저장에 실패했습니다."); }
          });
          namesBox.replaceChildren(table, el("p", "color:#999;font-size:11px;margin:4px 0", "마지막 갱신 " + new Date().toISOString().slice(0,19).replace("T"," ")), save);
          return;
        } catch (e) { noteReason(base, "connection", e?.name + ": " + (e?.message || e)); }
      }
      const reasonText = { permission: "허락 없음", connection: "연결 실패", empty: "빈 응답", "no-response": "뒷단 응답 없음", timeout: "시간 초과", http: "서버 오류 응답", parse: "응답 해석 실패" };
      const reasons = failReasons.map((r) => r.replace(/: ([a-z-]+)/, (m, code) => ": " + (reasonText[code] || code))).join(" / ") || "연결 실패";
      namesBox.replaceChildren(el("p", "color:#bbb;font-size:12px",
        "뮤즈 사용량을 불러오지 못했습니다. 이유: " + reasons + (failReasons.some((r) => r.includes(": permission")) ? " — 허락 받기 버튼을 눌러 주세요." : "")));
      refreshPermitButton();
    }
    loadNames();

    // 깨우기 (메인/일반) + 채팅 고정
    const generalRooms = Array.isArray(cfg.generalMuseNudgeRooms) && cfg.generalMuseNudgeRooms.length
      ? cfg.generalMuseNudgeRooms
      : (cfg.generalMuseNudgeRoom ? [cfg.generalMuseNudgeRoom] : []);
    const profiles = [
      { key: "main", title: "메인 뮤즈 깨우기", enabled: cfg.mainMuseNudgeEnabled,
        idle: cfg.mainMuseIdleMinutes, message: cfg.mainMuseNudgeMessage,
        roomText: cfg.mainMuseNudgeRoom ? "메인 뮤즈 채팅 1개에 고정됨." : "메인 뮤즈 채팅을 아직 고정하지 않았어요." },
      { key: "general", title: "일반 뮤즈 깨우기", enabled: cfg.generalMuseNudgeEnabled,
        idle: cfg.generalMuseIdleMinutes, message: cfg.generalMuseNudgeMessage,
        roomText: generalRooms.length ? `일반 뮤즈 채팅 ${generalRooms.length}개에 고정됨.` : "일반 뮤즈 채팅을 추가해 주세요." }
    ];
    for (const profile of profiles) {
      const box = section(""); box.firstChild?.remove();
      const roomStatus = el("p", "margin:2px 0;color:#bbb;font-size:12px", profile.roomText);
      box.appendChild(switchRow(profile.title, profile.enabled, async (on) => {
        const keys = profile.key === "main"
          ? { enabled: "mainMuseNudgeEnabled", idle: "mainMuseIdleMinutes", message: "mainMuseNudgeMessage" }
          : { enabled: "generalMuseNudgeEnabled", idle: "generalMuseIdleMinutes", message: "generalMuseNudgeMessage" };
        await safeStorageSet({ [keys.enabled]: on });
        if (!on) return;
        // 깨우기를 켜면 현재 채팅 고정까지 처리 (팝업과 같은 방식)
        const roomId = currentRoomId();
        let stored;
        try { stored = await safeStorageGet(DEFAULTS); } catch { return; }
        const rooms = Array.isArray(stored.generalMuseNudgeRooms) && stored.generalMuseNudgeRooms.length
          ? stored.generalMuseNudgeRooms
          : (stored.generalMuseNudgeRoom ? [stored.generalMuseNudgeRoom] : []);
        if (profile.key === "main") {
          if (rooms.includes(roomId)) { roomStatus.textContent = "이 채팅은 일반 뮤즈에 이미 추가돼 있어요."; return; }
          await safeStorageSet({ mainMuseNudgeRoom: roomId, museToolsMainPinManualUnpin: false });
          roomStatus.textContent = `메인 뮤즈 채팅에 고정했어요: ${document.title || currentRoomId()}`;
        } else {
          if (stored.mainMuseNudgeRoom === roomId) { roomStatus.textContent = "이 채팅은 메인 뮤즈에 이미 고정돼 있어요."; return; }
          if (!rooms.includes(roomId)) rooms.push(roomId);
          await safeStorageSet({ generalMuseNudgeRooms: rooms, generalMuseNudgeRoom: "" });
          roomStatus.textContent = `일반 뮤즈 채팅 ${rooms.length}개에 고정됨: ${document.title || currentRoomId()}`;
        }
      }));
      box.appendChild(roomStatus);
      const idleRow = el("div", "display:flex;align-items:center;gap:6px;margin:6px 0;font-size:12px;color:#bbb");
      idleRow.appendChild(el("span", "", "대화가 멈춘 뒤 기다릴 시간"));
      const idleInput = document.createElement("input");
      idleInput.type = "number";
      idleInput.min = "1"; idleInput.max = "240"; idleInput.step = "1";
      idleInput.value = String(profile.idle || 10);
      idleInput.style.cssText = "width:56px;box-sizing:border-box;padding:4px;border:1px solid #555;border-radius:5px;background:#222;color:#eee";
      idleInput.addEventListener("change", () => {
        const minutes = Math.min(240, Math.max(1, Number(idleInput.value) || 10));
        idleInput.value = String(minutes);
        safeStorageSet({ [profile.key === "main" ? "mainMuseIdleMinutes" : "generalMuseIdleMinutes"]: minutes });
      });
      idleRow.append(idleInput, el("span", "", "분"));
      box.appendChild(idleRow);
      box.appendChild(el("label", "display:block;margin:4px 0 3px;font-size:12px;color:#bbb", "메시지"));
      const messageInput = document.createElement("textarea");
      messageInput.rows = 3;
      messageInput.maxLength = 10000;
      messageInput.value = profile.message || "";
      messageInput.style.cssText = "width:100%;box-sizing:border-box;padding:6px;border:1px solid #555;border-radius:6px;background:#222;color:#eee;resize:vertical";
      messageInput.addEventListener("change", () => {
        safeStorageSet({
          [profile.key === "main" ? "mainMuseNudgeMessage" : "generalMuseNudgeMessage"]:
            messageInput.value.trim()
        });
      });
      box.appendChild(messageInput);
      window.__museToolsSafeSection(() => bodyBox.appendChild(box));
    }

    // 최근 기록
    const recordsBox = section("최근 기록");
    const grouped = new Map();
    for (const r of [...(cfg.museToolsApprovalHistory || []), ...(cfg.museToolsFileHistory || [])]) {
      const key = String(r?.text || r?.message || r);
      const prev = grouped.get(key);
      grouped.set(key, { ...(typeof r === "object" ? r : { text: key }), count: (prev?.count || 0) + 1 });
    }
    const records = [...grouped.values()].slice(-10).reverse();
    if (!records.length) {
      recordsBox.appendChild(el("p", "color:#bbb;font-size:12px", "기록 없음"));
    } else {
      const list = el("ul", "margin:4px 0;padding-left:0;list-style:none;width:100%;font-size:12px;color:#ccc");
      for (const record of records) {
        const at = record?.at || record?.time || record?.timestamp;
        const time = at ? (() => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).formatToParts(new Date(at)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day} ${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}`; })() : "";
        list.appendChild(el("li", "margin:2px 0;width:100%;word-break:break-all;text-align:left", (time ? time + " " : "") + String(record?.text || record?.message || record) + (record?.count > 1 ? ` (${record.count}회)` : "")));
      }
      recordsBox.appendChild(list);
    }
    bodyBox.append(recordsBox, status);
    const inviteTestButton = el("button", "margin:8px 0;padding:5px 12px;border:1px solid #555;border-radius:6px;background:#333;color:#fff;cursor:pointer", "초대 시험");
    inviteTestButton.type = "button";
    inviteTestButton.addEventListener("click", () => window.__museToolsInviteCopyTest?.());
    window.__museToolsSafeSection(() => bodyBox.appendChild(inviteTestButton));
    try {
      const diag = [...panel.querySelectorAll("[role='switch']")].map((b) => { const r = b.getBoundingClientRect(); return `${b.textContent.trim()}:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}`; }).join(" ");
      const railR = gear.getBoundingClientRect();
      const entry = { at: Date.now(), text: `위치 토글 ${diag} 아이콘 ${Math.round(railR.left)},${Math.round(railR.top)}` };
      safeStorageGet({ museToolsApprovalHistory: [] }, (c) => safeStorageSet({ museToolsApprovalHistory: [...(c.museToolsApprovalHistory || []), entry].slice(-50), museToolsPositionLog: entry.text }));
    } catch {}
    new ResizeObserver(() => { if (panel?.isConnected && panel.offsetHeight > 120 && !minimized) { panel.dataset.savedHeight = panel.offsetHeight + "px"; const r = panel.getBoundingClientRect(); safeStorageSet({ museToolsSettingsPanelPos: { left: r.left, top: r.top, height: panel.offsetHeight } }); } }).observe(panel);
    document.documentElement.appendChild(panel);
    overlapTimer = setInterval(checkOverlap, 500);
  }

  gear.addEventListener("click", openPanel);
  safeOnMessage((message) => {
    if (message?.type === "muse-tools-toggle-settings") openPanel();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panel) closePanel();
  });

  placeIcons();
  let placeTimer = null;
  new MutationObserver(() => {
    if (placeTimer) return;
    placeTimer = setTimeout(() => { placeTimer = null; placeIcons(); }, 400);
  }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(placeIcons, 3000);
})();

(() => { const has = /invite|pair/i.test(location.href); if (has) { try { const r = chrome.storage.local.set({ museToolsInviteLinkReceived: true }); if (r && r.catch) r.catch(() => {}); } catch {} } })();

(() => {
  let done = false;
  const inviteCopyTest = async () => {
    if (done) return;
    const btns = [...document.querySelectorAll("button,[role='button'],a")].filter((b) => !b.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle"));
    let copyBtn = btns.find((b) => /링크 복사|copy.*link/i.test(b.textContent || b.getAttribute("aria-label") || ""));
    if (!copyBtn) {
      const settingsBtn = btns.find((b) => /초대|invite/i.test(b.textContent || b.getAttribute("aria-label") || ""));
      if (!settingsBtn) return;
      settingsBtn.click();
      await new Promise((r) => setTimeout(r, 800));
      const btns2 = [...document.querySelectorAll("button,[role='button'],a")].filter((b) => !b.closest("#muse-tools-settings-panel,#muse-tools-settings-button,#muse-tools-usage-circle"));
      copyBtn = btns2.find((b) => /링크 복사|copy.*link/i.test(b.textContent || b.getAttribute("aria-label") || ""));
      if (!copyBtn) return;
    }
    done = true;
    try {
      copyBtn.click();
      await new Promise((r) => setTimeout(r, 600));
      const text = await navigator.clipboard.readText().catch(() => "");
      const received = Boolean(text && /^https?:\/\//.test(text.trim()));
      try { const r = chrome.storage.local.set({ museToolsInviteLinkReceived: received }); if (r && r.catch) r.catch(() => {}); } catch {}
    } catch { try { const r = chrome.storage.local.set({ museToolsInviteLinkReceived: false }); if (r && r.catch) r.catch(() => {}); } catch {} }
  };
  window.__museToolsInviteCopyTest = () => { done = false; return inviteCopyTest(); };
})();
