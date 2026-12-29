"use strict";
const $ = (id) => document.getElementById(id);
const imgIcon=(n,a)=>`<img class="tg-icon" src="/static/tg-${n}.svg" alt="${a}">`;
let me = null, lastId = 0, stopped = false;
let participants = [], allParticipants = [], lastDateKey = ""; // participants=이 방, all=전체
let channels = [], currentChannelId = null;
let serverTyping = []; // 서버 입력 중 상태 [{participant_id,name,remaining_sec}]
let replyTo = null, editingMessageId = null, pendingAttachments = [], lastChanged = 0; // 0.9.0
const APP_VERSION = "1.1.69"; // 지금 화면 버전(새 버전 감지 기준)

// 1.1.67 PWA 안내: 닫으면 저장해 다시 띄우지 않고, 그냥 두면 자동으로 사라진다.
if (!localStorage.getItem("ai-room-pwa-hint-dismissed")) {
  $("pwa-hint").hidden = false;
  setTimeout(() => { $("pwa-hint").hidden = true; }, 8000);
}
$("pwa-hint-close").addEventListener("click", () => {
  localStorage.setItem("ai-room-pwa-hint-dismissed", "1");
  $("pwa-hint").hidden = true;
});
let deferredInstallPrompt = null;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    if (reg.sync) reg.sync.register("ai-room-offline-queue").catch(() => {});
  }).catch(() => {});
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data && e.data.type === "flush-offline-queue") flushOfflineQueue();
  });
}
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); deferredInstallPrompt = e;
  const b = document.getElementById("install-btn"); if (b) b.hidden = false;
});
window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  const b = document.getElementById("install-btn"); if (b) b.hidden = true;
});
// 9 오프라인 동기화: 오프라인 큐(localStorage), 재연결 시 순서대로 전송
const OFFLINE_KEY = "ai-room-offline-queue";
function offlineQueue() {
  try { return JSON.parse(localStorage.getItem(OFFLINE_KEY) || "[]"); } catch (e) { return []; }
}
function saveOfflineQueue(q) {
  localStorage.setItem(OFFLINE_KEY, JSON.stringify(q));
  const el = document.getElementById("offline-queue-state");
  if (el) { el.hidden = !q.length;
    el.textContent = q.length ? `오프라인 대기 ${q.length}개 — 연결되면 자동으로 보냅니다.` : ""; }
}
function queueOffline(payload) {
  const q = offlineQueue(); q.push(payload); saveOfflineQueue(q);
}
let flushingQueue = false;
async function flushOfflineQueue() {
  if (flushingQueue || !navigator.onLine) return;
  flushingQueue = true;
  try {
    let q = offlineQueue();
    while (q.length) {
      await api("/api/messages", {method: "POST", body: JSON.stringify(q[0])});
      q = q.slice(1); saveOfflineQueue(q);
    }
    if (typeof poll === "function" && me) await poll().catch(() => {});
  } catch (e) { /* 아직 오프라인이면 큐에 남긴다 */ }
  flushingQueue = false;
}
window.addEventListener("online", flushOfflineQueue);
window.addEventListener("offline", () => saveOfflineQueue(offlineQueue()));

async function api(path, opts) {
  const r = await fetch(path, Object.assign({headers: {"Content-Type": "application/json"}}, opts));
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || r.status), {status: r.status, data});
  return data;
}



// ---- 대표 이미지·연결 방식 배지(0.8.0): 외부 이미지 없이 코드 안 SVG로 그린다 ----
// 이름이 아니라 실제 연결 방식(kind)으로 구분한다. 예: 이름이 키링이어도
// kind가 bridge면 비서형(전달 다리) 배지와 그림으로 표시한다.
const KIND_ICONS = {
  owner: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17l-1.2-8.2L8 12l4-6 4 6 5.2-3.2L20 17z" fill="currentColor"/><rect x="4" y="18.4" width="16" height="2" rx="1" fill="currentColor"/></svg>',
  api: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><path d="M9 7V4M15 7V4M9 20v-3M15 20v-3M7 9H4M7 15H4M20 9h-3M20 15h-3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  bridge: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H9l-5 4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="8.5" cy="10.5" r="1.3" fill="currentColor"/><circle cx="12.5" cy="10.5" r="1.3" fill="currentColor"/><circle cx="16.5" cy="10.5" r="1.3" fill="currentColor"/></svg>',
  all: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2" fill="currentColor"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5z" fill="currentColor"/><circle cx="17" cy="9" r="2.6" fill="currentColor" opacity=".65"/><path d="M16.4 15.2c2.7.2 4.5 1.8 5.1 4.8h-4.2c-.3-2-1-3.6-2-4.7z" fill="currentColor" opacity=".65"/></svg>',
};
function kindOf(p) {
  if (!p) return "bridge";
  if (p.id === "__all__") return "all";
  if (p.role === "owner" || p.kind === "owner") return "owner";
  return p.kind === "api" ? "api" : "bridge";
}
function badgeText(p) {
  const kind = kindOf(p);
  return kind === "owner" ? "주인" : kind === "api" ? "API형"
    : kind === "all" ? "모두" : "비서형(전달 다리)";
}
function badgeEl(p) {
  const badge = document.createElement("span");
  badge.className = "badge badge-" + kindOf(p);
  badge.textContent = badgeText(p);
  return badge;
}
// 1.1.60 메시지 발신자 이름 옆 사람·AI 배지
function senderBadgeEl(p) {
  const isAi = p && p.role === "ai";
  const badge = document.createElement("span");
  badge.className = "sender-badge " + (isAi ? "sender-badge-ai" : "sender-badge-person");
  badge.textContent = isAi ? "AI" : "사람";
  badge.setAttribute("aria-label", isAi ? "AI 발신자" : "사람 발신자");
  return badge;
}
// size: "sm"(방 목록·멘션) | ""(메시지) | "lg"(AI 관리)
// 공식 브랜드 대표 SVG: Gemini·Claude는 Simple Icons(CC0, 상표는 각 사 소유),
// GPT는 Wikimedia ChatGPT 로고. 뮤즈·키링은 공식 아이콘이 없어 일반 아이콘(공식 아님).
const BRAND_ICONS = {
  gemini: '<svg fill="#8E75B2" role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81"/></svg>',
  gpt: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 2406 2406">\n\t<path d="M1 578.4C1 259.5 259.5 1 578.4 1h1249.1c319 0 577.5 258.5 577.5 577.4V2406H578.4C259.5 2406 1 2147.5 1 1828.6V578.4z" fill="#74aa9c"/>\n\t<path id="a" d="M1107.3 299.1c-197.999 0-373.9 127.3-435.2 315.3L650 743.5v427.9c0 21.4 11 40.4 29.4 51.4l344.5 198.515V833.3h.1v-27.9L1372.7 604c33.715-19.52 70.44-32.857 108.47-39.828L1447.6 450.3C1361 353.5 1237.1 298.5 1107.3 299.1zm0 117.5-.6.6c79.699 0 156.3 27.5 217.6 78.4-2.5 1.2-7.4 4.3-11 6.1L952.8 709.3c-18.4 10.4-29.4 30-29.4 51.4V1248l-155.1-89.4V755.8c-.1-187.099 151.601-338.9 339-339.2z" fill="#fff"/>\n\t<use xlink:href="#a" transform="rotate(60 1203 1203)"/>\n  \t<use xlink:href="#a" transform="rotate(120 1203 1203)"/>\n\t<use xlink:href="#a" transform="rotate(180 1203 1203)"/>\n\t<use xlink:href="#a" transform="rotate(240 1203 1203)"/>\n\t<use xlink:href="#a" transform="rotate(300 1203 1203)"/>\n\n</svg>',
  claude: '<svg fill="#D97757" role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/></svg>',
  muse: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  keyring: '<svg viewBox="0 0 24 24"><circle cx="8" cy="14" r="5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 10L21 3M17 5l3 3M14 8l2 2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
};
function brandIcon(p) {
  const key = `${p?.provider||""} ${p?.id||""} ${p?.name||""} ${p?.mention_name||""}`.toLowerCase();
  if (/gemini|제미나이/.test(key)) return BRAND_ICONS.gemini;
  if (/openai|gpt|지피티|chatgpt/.test(key)) return BRAND_ICONS.gpt;
  if (/anthropic|claude|클로드/.test(key)) return BRAND_ICONS.claude;
  if (/keyring|키링/.test(key)) return BRAND_ICONS.keyring;
  if (/muse|뮤즈/.test(key)) return BRAND_ICONS.muse;
  return null;
}
function avatarEl(p, size) {
  const avatar = document.createElement("span");
  avatar.className = "avatar" + (size ? " avatar-" + size : "");
  avatar.innerHTML = brandIcon(p) || KIND_ICONS[kindOf(p)];
  avatar.style.background = (p && p.badge_color) || "#364571";
  avatar.title = badgeText(p);
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}
for (const el of document.querySelectorAll("[data-kind-icon]")) {
  el.innerHTML = KIND_ICONS[el.dataset.kindIcon] || "";
}

// ---- 페이지 안 플로팅 대화창(0.6.0): 크롬 기본 대화창 대신 쓴다 ----
// 버튼: 아래 '취소'는 아무것도 하지 않고 닫고, 오른쪽 실행 버튼은 입력값·승인을
// 돌려준다. ESC·바깥 클릭도 취소와 같다. 알림은 '확인' 버튼 하나로 닫는다.
let floatingResolve = null, floatingCancelValue = false;
function floatingFinish(value) {
  const resolve = floatingResolve;
  floatingResolve = null;
  if ($("floating-dialog").open) $("floating-dialog").close();
  if (resolve) resolve(value);
}
function floatingDialog({title, message = "", inputLabel = null,
                         confirmText = "확인", danger = false, hideCancel = false}) {
  if (floatingResolve) floatingFinish(floatingCancelValue);
  floatingCancelValue = inputLabel ? null : false;
  $("floating-title").textContent = title;
  $("floating-message").textContent = message;
  $("floating-message").hidden = !message;
  $("floating-input-row").hidden = !inputLabel;
  $("floating-input-label").textContent = inputLabel || "";
  $("floating-input").value = "";
  $("floating-cancel").hidden = hideCancel;
  const confirmBtn = $("floating-confirm");
  confirmBtn.textContent = confirmText;
  confirmBtn.className = "btn " + (danger ? "btn-danger" : "btn-primary");
  return new Promise((resolve) => {
    floatingResolve = resolve;
    $("floating-dialog").showModal();
    (inputLabel ? $("floating-input") : confirmBtn).focus();
  });
}
function floatingPrompt(title, inputLabel, confirmText) {
  return floatingDialog({title, inputLabel, confirmText});
}
function floatingConfirm(title, message, confirmText) {
  return floatingDialog({title, message, confirmText, danger: true});
}
function floatingAlert(title, message) {
  return floatingDialog({title, message, confirmText: "확인", hideCancel: true});
}
$("floating-confirm").addEventListener("click", () =>
  floatingFinish($("floating-input-row").hidden ? true : $("floating-input").value));
$("floating-cancel").addEventListener("click", () => floatingFinish(floatingCancelValue));
$("floating-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); $("floating-confirm").click(); }
});
$("floating-dialog").addEventListener("close", () => {
  if (floatingResolve) floatingFinish(floatingCancelValue);
});

function renderStop() {
  const label = stopped ? "재개" : "비상 정지";
  $("stop-btn").textContent = label;
  $("stop-btn-panel").textContent = label;
  $("stop-state").textContent = stopped ? "비상 정지 중" : "정상";
}

function renderTyping() {
  const box = $("typing");
  const stopped = $("stop-state").textContent === "비상 정지 중";
  box.hidden = serverTyping.length === 0 && !stopped;
  const left = $("typing-left");
  left.textContent = serverTyping.length === 0 ? "" :
    serverTyping.length === 1 ? `${serverTyping[0].name} 입력 중` :
    `${serverTyping[0].name} 외 ${serverTyping.length - 1}명 입력 중`;
  $("typing-stop").hidden = !stopped;
  const work = $("typing-work");
  work.hidden = serverTyping.length === 0;
  work.textContent = `작업 중 ${serverTyping.length}건`;
  const list = $("work-list");
  list.innerHTML = "";
  for (const t of serverTyping) {
    const li = document.createElement("li");
    li.textContent = `${t.name} — 답글 작성 중 (남은 ${t.remaining_sec}초)`;
    if (me && me.role === "owner") {
      // 버튼: 작업 모니터 입력 중 항목 오른쪽 '취소', 주인만 눌러 입력 중·전달 작업을 취소
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "btn btn-danger-outline cancel-btn"; btn.textContent = "취소";
      btn.addEventListener("click", async () => {
        await api(`/api/typing/${encodeURIComponent(t.participant_id)}/cancel`,
                  {method: "POST", body: "{}"});
        await poll();
      });
      li.appendChild(btn);
    }
    list.appendChild(li);
  }
  $("work-empty").hidden = serverTyping.length > 0;
}

function renderMonitor(mon) {
  if (!mon) return;
  const rows = [
    `참여자 ${mon.participants_active}/${mon.participants_total} 활성`,
    `메시지 오늘 ${mon.messages_today} · 전체 ${mon.messages_total}`,
    `전달 대기 ${mon.bridge_pending} · 완료 ${mon.bridge_done}` +
      ` · 취소 ${mon.bridge_cancelled} · 시간초과 ${mon.bridge_timeout}`,
    ...mon.usage.map((u) => `${u.name} 시간 ${u.hour_calls}/${mon.limits.hourly_per_ai}` +
      ` · 오늘 ${u.day_calls}/${mon.limits.daily_per_ai}회` +
      ` · 토큰 ${u.day_tokens}/${mon.limits.daily_tokens_per_ai}`),
  ];
  const ul = $("monitor-numbers");
  ul.innerHTML = "";
  for (const row of rows) {
    const li = document.createElement("li"); li.textContent = row; ul.appendChild(li);
  }
  const graph = $("usage-graph");
  if (graph && mon.usage_series) {
    graph.innerHTML = "";
    const max = Math.max(1, ...mon.usage_series.map((d) => d.calls));
    for (const d of mon.usage_series) {
      const row = document.createElement("div"); row.className = "usage-row";
      const label = document.createElement("span"); label.textContent = d.date.slice(5);
      const bar = document.createElement("span"); bar.className = "usage-bar";
      bar.style.width = Math.round(d.calls / max * 100) + "%";
      const val = document.createElement("span");
      val.textContent = `${d.calls}회·${d.tokens}토큰`;
      row.append(label, bar, val); graph.appendChild(row);
    }
  }
  const fl = $("free-limit-state");
  if (fl && mon.free_limit) {
    fl.textContent = mon.free_limit.auto_stopped
      ? "무료 한도 도달로 AI 호출 자동 정지 중"
      : `오늘 무료 사용 ${mon.free_limit.today_calls}/${mon.free_limit.free_daily_calls}회` +
        ` · ${mon.free_limit.today_tokens}/${mon.free_limit.free_daily_tokens}토큰`;
  }
}

function participantById(id) { return participants.find((p) => p.id === id) || allParticipants.find((p) => p.id === id); }

async function loadParticipants() {
  // 참여자 목록은 서버에서 불러온다(이름 하드코딩 금지 M01). 왼쪽 목록은 이 방 참여자만.
  const all = await api("/api/participants");
  allParticipants = all.participants;
  if (currentChannelId) {
    const data = await api(`/api/participants?channel_id=${currentChannelId}`);
    participants = data.participants;
  } else {
    participants = allParticipants;
  }
  $("participants-empty-manage").hidden = $("participants-empty").hidden =
    participants.some((p) => p.role === "ai");
  const ul = $("participants");
  ul.innerHTML = "";
  for (const p of participants) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "participant-name";
    name.textContent = p.name + (me && p.id === me.id ? " (나)" : "") +
      (p.active ? "" : " (비활성)");
    li.append(avatarEl(p, "sm"), name, badgeEl(p));
    li.dataset.participantId = p.id;
    li.addEventListener("click", () => showParticipantFloating(p));
    li.addEventListener("contextmenu", (e) => { e.preventDefault(); showRemoveFloating(p); });
    ul.appendChild(li);
  }
}

function showParticipantFloating(p) {
  const d = $("participant-detail"); d.innerHTML = "";
  const title = document.createElement("h3"); title.textContent = p.name;
  const sub = document.createElement("p"); sub.textContent = `@${p.mention_name || p.name} · ${badgeText(p)}${p.active ? "" : " · 비활성"}`;
  d.append(avatarEl(p, "lg"), title, sub);
  if (me && me.role === "owner" && p.role !== "owner") {
    const btn = document.createElement("button"); btn.type = "button"; btn.className = "btn btn-danger-outline"; btn.textContent = "이 방에서 내보내기";
    btn.addEventListener("click", () => { $("participant-dialog").close(); showRemoveFloating(p); });
    d.appendChild(btn);
  }
  $("participant-dialog").showModal();
}
async function showRemoveFloating(p) {
  if (!me || me.role !== "owner" || p.role === "owner" || !currentChannelId) return;
  const ok = await floatingConfirm("이 방에서 내보내기", `${p.name}을(를) 이 방에서 내보낼까요? 계정은 그대로 유지됩니다.`, "내보내기");
  if (!ok) return;
  try {
    await api(`/api/channels/${currentChannelId}/participants/${encodeURIComponent(p.id)}`, {method: "DELETE"});
    await loadChannels(); await loadParticipants();
    if ($("ai-manage-dialog").open) await loadAiManage();
  } catch (e) { await floatingAlert("내보내기 실패", e.message); }
}
$("participant-close").addEventListener("click", () => $("participant-dialog").close());
$("participant-dialog").addEventListener("click", (e) => { if (e.target === $("participant-dialog")) $("participant-dialog").close(); });
function dateKey(d) { return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate(); }

function renderMessage(m) {
  const when = new Date(m.ts * 1000);
  const mine = me && m.author_id === me.id;
  const system = m.kind === "system" || m.author_id === "system";
  const row = document.createElement("div");
  row.className = "msg-row" + (mine ? " mine" : "") + (system ? " system" : "");
  row.dataset.messageId = m.id;
  if (!system && !mine) {
    row.appendChild(avatarEl(participantById(m.author_id) ||
      {role: m.author_role, kind: m.author_kind, badge_color: m.badge_color}));
  }
  const wrap = document.createElement("div");
  if (!system) {
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    const name = document.createElement("b"); name.textContent = m.author_name;
    const author = participantById(m.author_id) ||
      {role: m.author_role, kind: m.author_kind};
    const badge = senderBadgeEl(author);
    const time = document.createElement("small");
    time.textContent = when.toLocaleTimeString("ko-KR", {hour: "2-digit", minute: "2-digit"});
    meta.append(name, badge, time);
    if (m.edited && !m.deleted) {
      const ed = document.createElement("small");
      ed.className = "edited-mark"; ed.textContent = "(수정됨)";
      meta.appendChild(ed);
    }
    wrap.appendChild(meta);
  }
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (m.reply_to) { // 0.9.0 답장 원문 함께 표시
    const quote = document.createElement("div");
    quote.className = "reply-quote";
    quote.textContent = m.reply_to.deleted
      ? "삭제된 메시지에 대한 답장"
      : `${m.reply_to.author_name}: ${m.reply_to.body}`;
    bubble.appendChild(quote);
  }
  const p = document.createElement("p");
  p.textContent = m.deleted ? "삭제된 메시지입니다." : m.body;
  if (m.deleted) p.className = "deleted-body";
  bubble.appendChild(p);
  for (const att of (m.attachments || [])) {
    const card = document.createElement("div"); card.className = "attachment-card";
    const head = document.createElement("div"); head.className = "attachment-head";
    const label = document.createElement("span"); label.className = "attachment-name";
    label.innerHTML = `<img class="tg-icon" src="/static/tg-attach.svg" alt="첨부"> ${att.filename} (${Math.max(1, Math.round(att.size / 1024))}KB)`;
    head.appendChild(label); card.appendChild(head);
    if ((att.mime || "").startsWith("image/")) {
      const img = document.createElement("img"); img.className = "attachment-thumb";
      img.src = att.download_url; img.alt = att.filename;
      img.addEventListener("click", () => showImageLarge(att));
      card.appendChild(img);
    } else {
      const view = document.createElement("button");
      view.type = "button"; view.className = "btn btn-ghost"; view.textContent = "내용 보기";
      const pre = document.createElement("pre"); pre.className = "attachment-preview"; pre.hidden = true;
      view.addEventListener("click", async () => {
        if (pre.hidden && !pre.textContent) {
          try { const r = await api(`/api/attachments/${att.id}/text`); pre.textContent = r.text || ""; }
          catch (err) { pre.textContent = "미리보기를 불러오지 못했어요"; }
        }
        pre.hidden = !pre.hidden;
        view.textContent = pre.hidden ? "내용 보기" : "접기";
      });
      head.appendChild(view); card.appendChild(pre);
    }
    const dl = document.createElement("a"); dl.className = "attachment-link attachment-download";
    dl.href = att.download_url; dl.setAttribute("download", att.filename); dl.textContent = "다운로드";
    card.appendChild(dl);
    bubble.appendChild(card);
  }
  wrap.appendChild(bubble);
  if (!m.deleted && /예\s*\/\s*아니오/.test(m.body||"")) {
    const brow=document.createElement("div"); brow.className="bot-buttons";
    for (const label of ["예","아니오"]) { const b=document.createElement("button"); b.type="button"; b.className="bot-btn"; b.textContent=label; brow.appendChild(b); }
    const link=document.createElement("button"); link.type="button"; link.className="bot-btn bot-btn-wide"; link.textContent="링크 열기"; brow.appendChild(link);
    wrap.appendChild(brow);
  }
  if (!m.deleted && (m.reactions || []).length) {
    const rrow = document.createElement("div"); rrow.className = "reactions-row";
    for (const r of m.reactions) {
      if (!r.count) continue;
      const chip = document.createElement("span"); chip.className = "reaction-chip";
      chip.textContent = `${r.emoji} ${r.count}`;
      chip.title = r.names.join(", ");
      rrow.appendChild(chip);
    }
    if (rrow.children.length) wrap.appendChild(rrow);
  }
  if (!system && !m.deleted) { // 0.9.0 답장·자기 메시지 수정/삭제
    const actions = document.createElement("div");
    actions.className = "msg-actions";
    const reactBtn = document.createElement("button");
    reactBtn.type = "button"; reactBtn.className = "btn btn-ghost msg-action-btn react-btn";
    reactBtn.textContent = "반응";
    const picker = document.createElement("span"); picker.className = "reaction-picker"; picker.hidden = true;
    for (const emoji of ["👍","❤️","😂","🎉","👀"]) {
      const eb = document.createElement("button");
      eb.type = "button"; eb.className = "btn btn-ghost reaction-emoji"; eb.textContent = emoji;
      eb.addEventListener("click", async () => {
        try {
          const r = await api(`/api/messages/${m.id}/reactions`, {method: "POST", body: JSON.stringify({emoji})});
          upsertMessage(r.message);
        } catch (err) { await floatingAlert("반응하지 못했어요", err.message); }
      });
      picker.appendChild(eb);
    }
    reactBtn.addEventListener("click", () => { picker.hidden = !picker.hidden; });
    actions.append(reactBtn, picker);
    const replyBtn = document.createElement("button");
    replyBtn.type = "button"; replyBtn.className = "btn btn-ghost msg-action-btn";
    replyBtn.textContent = "답장";
    replyBtn.addEventListener("click", () => startReply(m));
    actions.appendChild(replyBtn);
    const saveBtn = document.createElement("button");
    saveBtn.type = "button"; saveBtn.className = "btn btn-ghost msg-action-btn"; saveBtn.textContent = "전달·저장";
    saveBtn.addEventListener("click", () => {
      const saved = JSON.parse(localStorage.getItem("airoom-saved") || "[]");
      saved.push({body: m.body, from: m.author_name || "", at: Date.now()});
      localStorage.setItem("airoom-saved", JSON.stringify(saved));
      $("saved-count").textContent = `글 ${saved.length}개`;
    });
    actions.appendChild(saveBtn);
    if (m.author_role === "ai") {
      const regenBtn = document.createElement("button");
      regenBtn.type = "button"; regenBtn.className = "btn btn-ghost msg-action-btn";
      regenBtn.textContent = "재생성";
      regenBtn.addEventListener("click", async () => {
        try { await api(`/api/messages/${m.id}/regenerate`, {method: "POST", body: "{}"}); await poll(); }
        catch (err) { await floatingAlert("재생성하지 못했어요", err.message); }
      });
      const reaskBtn = document.createElement("button");
      reaskBtn.type = "button"; reaskBtn.className = "btn btn-ghost msg-action-btn";
      reaskBtn.textContent = "다른 AI 재질문";
      reaskBtn.addEventListener("click", () => openReask(m));
      actions.append(regenBtn, reaskBtn);
    }
    if ((m.attachments || []).length) {
      const readBtn = document.createElement("button");
      readBtn.type = "button"; readBtn.className = "btn btn-ghost msg-action-btn";
      readBtn.textContent = "첨부 독해";
      readBtn.addEventListener("click", async () => {
        try {
          const texts = [];
          for (const att of m.attachments) {
            const r = await api(`/api/attachments/${att.id}/text`);
            texts.push(`${r.filename}: ${r.text || "(추출된 텍스트 없음)"}`);
          }
          await floatingAlert("첨부 독해", texts.join("\n\n").slice(0, 3000));
        } catch (err) { await floatingAlert("첨부를 읽지 못했어요", err.message); }
      });
      actions.appendChild(readBtn);
    }
    if (mine) {
      const editBtn = document.createElement("button");
      editBtn.type = "button"; editBtn.className = "btn btn-ghost msg-action-btn";
      editBtn.textContent = "수정";
      editBtn.addEventListener("click", () => startEdit(m));
      const delBtn = document.createElement("button");
      delBtn.type = "button"; delBtn.className = "btn btn-ghost msg-action-btn";
      delBtn.textContent = "삭제";
      delBtn.addEventListener("click", async () => {
        const ok = await floatingConfirm("메시지 삭제",
          "내 메시지를 삭제할까요?", "삭제");
        if (!ok) return;
        try {
          const r = await api(`/api/messages/${m.id}`, {method: "DELETE"});
          upsertMessage(r.message); await loadChannels().catch(() => {});
        } catch (err) { await floatingAlert("삭제하지 못했어요", err.message); }
      });
      actions.append(editBtn, delBtn);
    }
    const curCh = channels.find((c) => c.id === currentChannelId);
    const isPinned = curCh && curCh.pinned && curCh.pinned.message_id === m.id;
    const pinBtn = document.createElement("button");
    pinBtn.type = "button"; pinBtn.className = "btn btn-ghost msg-action-btn pin-btn";
    pinBtn.textContent = isPinned ? "고정 해제" : "고정";
    pinBtn.addEventListener("click", async () => {
      try {
        await api(`/api/channels/${currentChannelId}/pin`, {method: "POST",
          body: JSON.stringify(isPinned ? {} : {message_id: m.id})});
        await loadChannels(); renderPinBar();
        document.querySelectorAll(".msg-row").forEach((r) => {
          const id = Number(r.dataset.messageId);
          const b = r.querySelector(".pin-btn");
          if (b) b.textContent = (!isPinned && id === m.id) ? "고정 해제" : "고정";
        });
      } catch (err) { await floatingAlert("고정하지 못했어요", err.message); }
    });
    actions.appendChild(pinBtn);
    wrap.appendChild(actions);
  }
  row.appendChild(wrap);
  let pressTimer = null;
  const showActions = () => {
    document.querySelectorAll(".msg-row.show-actions").forEach((r) => { if (r !== row) r.classList.remove("show-actions"); });
    row.classList.add("show-actions");
  };
  row.addEventListener("contextmenu", (e) => { e.preventDefault(); showActions(); });
  row.addEventListener("touchstart", () => { pressTimer = setTimeout(showActions, 500); }, {passive: true});
  row.addEventListener("touchend", () => clearTimeout(pressTimer));
  row.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pressTimer = setTimeout(showActions, 500);
  });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) row.addEventListener(ev, () => clearTimeout(pressTimer));
  return row;
}

function upsertMessage(m) {
  const old = document.querySelector(`[data-message-id="${m.id}"]`);
  if (old) old.replaceWith(renderMessage(m));
}

function appendMessage(m) {
  const when = new Date(m.ts * 1000);
  const key = dateKey(when);
  if (key !== lastDateKey) {
    lastDateKey = key;
    const div = document.createElement("div");
    div.className = "date-divider";
    div.textContent = when.toLocaleDateString("ko-KR",
      {year: "numeric", month: "long", day: "numeric", weekday: "long"});
    $("messages").appendChild(div);
  }
  const el = renderMessage(m);
  const prev = $("messages").lastElementChild;
  if (prev && prev.dataset.authorId === m.author_id && m.kind !== "system") el.classList.add("grouped");
  el.dataset.authorId = m.author_id;
  $("messages").appendChild(el);
}

// 0.9.0 답장·수정 상태 표시줄
function showReplyBar(title, body) {
  $("reply-bar-title").textContent = title || "";
  $("reply-bar-body").textContent = body || "";
  $("reply-bar").hidden = false;
}
function clearReplyEdit() {
  replyTo = null; editingMessageId = null;
  $("reply-bar").hidden = true;
}
function startReply(m) {
  editingMessageId = null; replyTo = m;
  showReplyBar(m.author_name, m.body || "");
  restoreDraft();
  $("send-input").focus();
}
function startEdit(m) {
  replyTo = null; editingMessageId = m.id;
  showReplyBar("내 메시지 수정 중", m.body || "");
  $("send-input").value = m.body;
  restoreDraft();
  $("send-input").focus();
}
$("reply-cancel-btn").addEventListener("click", () => {
  clearReplyEdit(); $("send-input").value = ""; updateComposerButtons();
});

function renderPinBar() {
  const cur = channels.find((c) => c.id === currentChannelId);
  const bar = $("pin-bar");
  if (!cur || !cur.pinned) { bar.hidden = true; return; }
  bar.hidden = false;
  $("pin-bar-btn").textContent = "고정: " + cur.pinned.preview;
  $("pin-bar-btn").onclick = () => {
    const el = document.querySelector(`[data-message-id="${cur.pinned.message_id}"]`);
    if (el) { el.scrollIntoView({behavior: "smooth", block: "center"}); el.classList.add("pin-highlight"); setTimeout(() => el.classList.remove("pin-highlight"), 1500); }
  };
}
function renderUnreadTotal() {
  const total = channels.reduce((sum, c) => sum + (c.unread || 0), 0);
  const el = $("unread-total");
  el.hidden = total === 0;
  el.textContent = total > 99 ? "99+" : String(total);
}
async function loadChannels() {
  const data = await api("/api/channels");
  channels = data.channels;
  if (!channels.some((c) => c.id === currentChannelId)) {
    const def = channels[0];
    currentChannelId = def ? def.id : null;
  }
  const sel = $("channel-select");
  sel.innerHTML = "";
  for (const c of channels) {
    const opt = document.createElement("option");
    opt.value = c.id; opt.textContent = c.name + (c.unread ? ` (${c.unread})` : "");
    opt.selected = c.id === currentChannelId;
    sel.appendChild(opt);
  }
  const cur = channels.find((c) => c.id === currentChannelId);
  const rl = $("room-list"); rl.innerHTML = "";
  const archived = new Set(JSON.parse(localStorage.getItem("airoom-archived") || "[]"));
  const archChannels = channels.filter((c) => archived.has(c.id));
  if (archChannels.length && !window._archView) {
    const ali = document.createElement("li"); ali.className = "room-item archive-row";
    ali.innerHTML = "<span><img class='tg-icon' src='/static/tg-archive.svg' alt='보관'></span><span class='room-item-name'>보관한 대화방</span><span class='room-item-preview'>보관 미리보기</span>";
    ali.addEventListener("click", async () => { window._archView = true; await loadChannels(); });
    rl.appendChild(ali);
  }
  if (window._archView) {
    const head = document.createElement("li"); head.className = "room-item archive-head";
    head.innerHTML = "<span><img class='tg-icon' src='/static/tg-arrow-left.svg' alt='뒤로'></span><span class='room-item-name'>보관한 대화방</span>";
    head.addEventListener("click", async () => { window._archView = false; await loadChannels(); });
    rl.appendChild(head);
  }
  for (const c of channels.filter((c) => window._archView ? archived.has(c.id) : !archived.has(c.id))) {
    const li = document.createElement("li");
    li.className = "room-item" + (c.id === currentChannelId ? " active" : "");
    const name = document.createElement("span"); name.className = "room-item-name"; name.textContent = c.name;
    li.appendChild(name);
    if (c.description) { const dv = document.createElement("span"); dv.className = "room-item-preview room-item-desc"; dv.textContent = c.description; dv.title = c.description; li.appendChild(dv); }
    else if (c.pinned) { const pv = document.createElement("span"); pv.className = "room-item-preview"; pv.textContent = c.pinned.preview; li.appendChild(pv); }
    if (c.unread) { const b = document.createElement("span"); b.className = "unread-badge" + ((c.muted || (JSON.parse(localStorage.getItem("airoom-muted") || "[]").includes(c.id))) ? " muted" : ""); b.setAttribute("aria-label", "안 읽은 글 " + c.unread + "개"); b.textContent = c.unread > 99 ? "99+" : c.unread; li.appendChild(b); }
    li.addEventListener("contextmenu", (e) => { e.preventDefault(); showRoomMenu(c, e.clientX, e.clientY); });
    li.addEventListener("click", async () => {
      document.body.classList.remove("mobile-list-open");
      if (c.id === currentChannelId) return;
      saveDraft(); currentChannelId = c.id; resetMessages(); await loadChannels(); restoreDraft(); await poll();
    });
    rl.appendChild(li);
  }
  const rd = $("room-desc");
  if (rd) { rd.textContent = cur && cur.description ? cur.description : ""; rd.title = rd.textContent; rd.hidden = !rd.textContent; }
  renderUnreadTotal(); renderPinBar();
  $("no-room").hidden = channels.length > 0;
  $("send-form").hidden = channels.length === 0;
  const owner = me && me.role === "owner";
  $("channel-add-btn").hidden = !owner;
  // 기본 채널은 삭제할 수 없으므로 삭제 버튼을 숨긴다
  $("channel-delete-btn").hidden = !(owner && cur);
}

function resetMessages() {
  lastId = 0; lastDateKey = ""; lastChanged = 0;
  clearReplyEdit(); pendingAttachments = []; renderAttachChips();
  $("messages").innerHTML = ""; $("messages-empty").hidden = true;
}

async function poll() {
  try {
    const q = currentChannelId ? `&channel_id=${currentChannelId}` : "";
    const ch = lastChanged ? `&changed_since=${lastChanged}` : "";
    const {messages, changed, server_time, typing, emergency_stop} =
      await api(`/api/messages?after=${lastId}${q}${ch}`);
    if (server_time) lastChanged = server_time;
    for (const m of (changed || [])) upsertMessage(m); // 수정·삭제 반영
    serverTyping = typing || [];
    $("conn").lastChild.textContent = "연결됨";
    stopped = emergency_stop; renderStop();
    for (const m of messages) {
      lastId = Math.max(lastId, m.id);
      appendMessage(m);
    }
    if (messages.length) $("messages").scrollTop = $("messages").scrollHeight;
    $("messages-empty").hidden = $("messages").children.length > 0 || !currentChannelId;
    if (currentChannelId) {
      await api(`/api/channels/${currentChannelId}/read`, {method: "POST", body: "{}"}).catch(() => {});
      const curCh = channels.find((c) => c.id === currentChannelId);
      if (curCh) curCh.unread = 0;
    }
    await loadChannels().catch(() => {});
    renderTyping();
    renderMonitor(await api("/api/monitor").catch(() => null));
    await loadParticipants().catch(() => {});
  } catch (e) {
    $("conn").lastChild.textContent = "연결 끊김";
    if (e.status === 401) location.reload();
  }
}

async function enter() {
  me = await api("/api/me");
  $("room-name").textContent = me.room_name;
  document.title = me.room_name;
  stopped = me.emergency_stop; renderStop();
  const ownerOnly = me.role !== "owner";
  $("stop-btn").hidden = ownerOnly;
  $("stop-btn-panel").hidden = ownerOnly;
  $("ai-manage-btn").hidden = ownerOnly;
  // 로그인 화면 완전 분리: 인증 뒤에만 방 화면으로 전환
  document.body.dataset.screen = "room";
  $("login").hidden = true;
  $("room").hidden = false;
  await loadChannels();
  await loadParticipants();
  await poll();
  saveOfflineQueue(offlineQueue());
  flushOfflineQueue();
  setInterval(poll, 3000);
  restoreDraft();
  $("send-input").focus();
}

function draftKey() { return "airoom-draft-" + currentChannelId; }
function saveDraft() {
  if (!currentChannelId) return;
  const v = $("send-input").value;
  if (v) { localStorage.setItem(draftKey(), v); $("draft-saved").hidden = false; }
  else { localStorage.removeItem(draftKey()); $("draft-saved").hidden = true; }
}
function restoreDraft() {
  const v = currentChannelId ? localStorage.getItem(draftKey()) : null;
  $("send-input").value = v || "";
  $("draft-saved").hidden = !v;
  updateComposerButtons();
}
let draftTimer = null;
function updateComposerButtons() {
  const hasText = !!$("send-input").value.trim() || pendingAttachments.length > 0;
  $("mic-btn").hidden = hasText;
  $("send-btn").hidden = !hasText;
}
function autoGrowSend() {
  updateComposerButtons();
  const el = $("send-input");
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 120) + "px";
}
$("send-input").addEventListener("input", () => { autoGrowSend();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 1000);
});
const PALETTE = ["#364571","#1e56cb","#0ea5a4","#16a34a","#65a30d","#ca8a04","#ea580c","#dc2626","#db2777","#9333ea","#7c3aed","#2563eb","#0891b2","#059669","#d97706","#b91c1c","#be185d","#6d28d9","#475569","#111827"];
function brandColor(p) {
  const s = ((p && (p.provider||"")) + " " + (p && (p.name||""))).toLowerCase();
  if (s.includes("gemini") || s.includes("제미나이")) return "#2563eb";
  if (s.includes("gpt") || s.includes("openai")) return "#059669";
  if (s.includes("claude") || s.includes("클로드")) return "#ea580c";
  if (s.includes("뮤즈") || s.includes("muse")) return "#7c3aed";
  return PALETTE[Math.abs([...s].reduce((a,c)=>a+c.charCodeAt(0),0)) % PALETTE.length];
}
function renderPalette() {
  const box = $("color-palette"); box.innerHTML = "";
  for (const c of PALETTE) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "color-swatch"; b.style.background = c; b.title = c;
    b.setAttribute("aria-pressed", $("pf-color").value === c ? "true" : "false");
    b.addEventListener("click", () => { $("pf-color").value = c; renderPalette(); });
    box.appendChild(b);
  }
}
$("menu-btn").addEventListener("click", () => { $("header-menu").hidden = !$("header-menu").hidden; });
document.addEventListener("click", (e) => {
  if (!$("header-menu").contains(e.target) && e.target.id !== "menu-btn") $("header-menu").hidden = true;
});
$("search-toggle-btn").addEventListener("click", () => { $("search-row").hidden = !$("search-row").hidden; });
$("search-btn-mobile").addEventListener("click", () => {
  $("search-input").value = $("search-input-mobile").value;
  $("search-btn").click();
});
$("back-btn").addEventListener("click", () => { if (window.innerWidth<=768) document.body.classList.add("mobile-list-open"); else history.back(); });
$("no-room-create").addEventListener("click", () => $("channel-add-btn").click());
$("channel-rename-btn").addEventListener("click", async () => {
  if (!currentChannelId) return;
  const name = await floatingPrompt("방 이름 바꾸기", "새 방 이름", "바꾸기");
  if (!name || !name.trim()) return;
  try { await api(`/api/channels/${currentChannelId}/rename`, {method:"POST", body: JSON.stringify({name: name.trim()})}); await loadChannels(); }
  catch (e) { await floatingAlert("바꾸지 못했어요", e.message); }
});
$("channel-leave-btn").addEventListener("click", async () => {
  if (!currentChannelId) return;
  const ok = await floatingConfirm("방 나가기", "이 방에서 나갈까요?", "나가기");
  if (!ok) return;
  try { await api(`/api/channels/${currentChannelId}/leave`, {method:"POST", body:"{}"}); currentChannelId = null; await loadChannels(); await poll(); }
  catch (e) { await floatingAlert("나가지 못했어요", e.message); }
});
$("channel-select").addEventListener("change", async (e) => {
  saveDraft();
  currentChannelId = Number(e.target.value);
  restoreDraft();
  resetMessages();
  await loadChannels();
  await loadParticipants();
  await poll();
});
$("channel-add-btn").addEventListener("click", async () => {
  // 플로팅 입력창: 상단 '방 추가' → 이름 입력 후 '만들기', '취소'는 만들지 않음.
  // 새 방은 주인 혼자 있는 빈 방으로 시작한다.
  const name = await floatingPrompt("새 방", "방 이름", "만들기");
  if (!name || !name.trim()) return;
  try {
    const data = await api("/api/channels", {method: "POST", body: JSON.stringify({name: name.trim()})});
    currentChannelId = data.channel.id;
    resetMessages();
    await loadChannels();
    await loadParticipants();
    await poll();
  } catch (err) { await floatingAlert("방을 만들지 못했어요", err.message); }
});
$("channel-delete-btn").addEventListener("click", async () => {
  const cur = channels.find((c) => c.id === currentChannelId);
  if (!cur) return;
  // 플로팅 확인창: '삭제'를 눌러야 삭제, '취소'·ESC·바깥 클릭은 삭제하지 않음
  const ok = await floatingConfirm("방 삭제",
    `'${cur.name}' 방과 그 방 메시지를 모두 삭제할까요?`, "삭제");
  if (!ok) return;
  try {
    await api(`/api/channels/${cur.id}`, {method: "DELETE"});
    currentChannelId = null;
    resetMessages();
    await loadChannels();
    await loadParticipants();
    await poll();
  } catch (err) { await floatingAlert("방을 삭제하지 못했어요", err.message); }
});

$("login-btn").addEventListener("click", async () => {
  const btn = $("login-btn");
  $("login-error").textContent = ""; $("login-error").hidden = true;
  btn.disabled = true; btn.textContent = "입장 중…";
  try {
    await api("/api/login", {method: "POST", body: JSON.stringify(
      {id: $("login-id").value.trim(), password: $("login-pw").value, otp: $("login-otp").value.trim()})});
  } catch (e) {
    $("login-error").textContent = "로그인 실패: " + (e.message || "아이디 또는 비밀번호가 맞지 않아요."); $("login-error").hidden = false;
    btn.disabled = false; btn.textContent = "단톡방 입장하기";
    return;
  }
  try {
    await enter(); // 성공하면 단톡방 화면으로 넘어간다
  } catch (e) {
    $("login-error").textContent = "로그인은 됐지만 방을 불러오지 못했어요: " + e.message; $("login-error").hidden = false;
    btn.disabled = false; btn.textContent = "단톡방 입장하기";
  }
});
$("login-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") $("login-btn").click(); });

// ---- @멘션 자동완성: 참여자 목록(서버 설정)에서 AI만 후보로 ----
let mentionStart = -1, mentionItems = [], mentionIndex = 0;
function closeMention() { $("mention-box").hidden = true; mentionStart = -1; mentionItems = []; }
function renderMention() {
  const box = $("mention-box");
  box.innerHTML = "";
  mentionItems.forEach((p, i) => {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-ghost mention-item"; btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", i === mentionIndex ? "true" : "false");
    btn.id = "mention-item-" + i;
    const label = document.createElement("span"); label.className = "mention-label";
    const nm = document.createElement("b"); nm.textContent = p.name + (me && p.id === me.id ? " (나)" : "");
    const call = document.createElement("small"); call.textContent = "@" + (p.mention_name || p.name) + (p.id === "__all__" ? " · 활성 AI 모두" : p.role === "ai" ? " · AI" : " · 본인");
    label.append(nm, call);
    btn.append(avatarEl(p, "sm"), label, badgeEl(p));
    btn.addEventListener("mousedown", (e) => { e.preventDefault(); pickMention(p); });
    box.appendChild(btn);
  });
  box.hidden = mentionItems.length === 0;
  const sel = box.children[mentionIndex];
  if (sel) { sel.scrollIntoView({block: "nearest"}); $("send-input").setAttribute("aria-activedescendant", sel.id); }
}
function pickMention(p) {
  const input = $("send-input");
  const cursor = input.selectionStart;
  const call = p.mention_name || p.name;
  input.value = input.value.slice(0, mentionStart) + "@" + call + " " + input.value.slice(cursor);
  const pos = mentionStart + call.length + 2;
  closeMention();
  input.focus(); input.setSelectionRange(pos, pos);
}
$("send-input").addEventListener("input", () => { autoGrowSend();
  const input = $("send-input");
  const before = input.value.slice(0, input.selectionStart);
  const match = before.match(/@([^\s@]*)$/);
  if (!match) { closeMention(); return; }
  mentionStart = before.length - match[0].length;
  const q = match[1].toLowerCase();
  mentionItems = participants.filter((p) => ((p.role === "ai" && p.active) || (me && p.id === me.id)) &&
    (p.name.toLowerCase().includes(q) ||
     (p.mention_name || "").toLowerCase().includes(q) || p.id.toLowerCase().includes(q)));
  // @all(@전체)은 자동완성 맨 위, 고르면 활성 AI 모두 호출(서버 parse_mentions)
  if ("all".startsWith(q) || "전체".includes(q) || q === "") {
    mentionItems.unshift({id: "__all__", name: "전체", mention_name: "all",
                          role: "ai", active: true, badge_color: "#3390ec"});
  }
  mentionIndex = 0;
  renderMention();
});
$("send-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && $("mention-box").hidden) {
    e.preventDefault(); $("send-form").requestSubmit(); return;
  }
  if ($("mention-box").hidden || !mentionItems.length) return;
  if (e.key === "ArrowDown") { e.preventDefault(); mentionIndex = (mentionIndex + 1) % mentionItems.length; renderMention(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); mentionIndex = (mentionIndex - 1 + mentionItems.length) % mentionItems.length; renderMention(); }
  else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(mentionItems[mentionIndex]); }
  else if (e.key === "Escape") { e.preventDefault(); closeMention(); }
});

$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = $("send-input").value.trim();
  if (!body && !pendingAttachments.length) return;
  try {
    if (editingMessageId) { // 0.9.0 자기 메시지 수정
      const r = await api(`/api/messages/${editingMessageId}`,
        {method: "PATCH", body: JSON.stringify({body})});
      upsertMessage(r.message);
    } else {
      const payload = {body, channel_id: currentChannelId,
        reply_to_id: replyTo ? replyTo.id : null,
        attachment_ids: pendingAttachments.map((a) => a.id)};
      if (!navigator.onLine) { queueOffline(payload); }
      else {
        try { await api("/api/messages", {method: "POST", body: JSON.stringify(payload)}); }
        catch (err) {
          if (err.status) throw err;
          queueOffline(payload); // 연결 실패면 오프라인 큐에 넣고 재연결 시 전송
        }
      }
      pendingAttachments = []; renderAttachChips();
    }
    clearReplyEdit();
    $("send-input").value = ""; updateComposerButtons();
    if (currentChannelId) localStorage.removeItem(draftKey());
    $("draft-saved").hidden = true;
    closeMention();
    await poll();
  } catch (err) { await floatingAlert("보내지 못했어요", err.message); }
});

// ---- 0.9.0 파일 첨부: 버튼+드래그, 개당 10MB, 허용 형식만 ----
const ATTACH_EXTS = [".png",".jpg",".jpeg",".gif",".webp",".txt",".md",".csv",
  ".json",".log",".pdf",".zip",".docx",".xlsx",".pptx",".mp3",".wav",".mp4"];
function renderAttachChips() {
  const box = $("attach-chips");
  box.innerHTML = "";
  box.hidden = pendingAttachments.length === 0;
  pendingAttachments.forEach((att, i) => {
    const chip = document.createElement("span");
    chip.className = "attach-chip";
    chip.innerHTML = `<img class="tg-icon" src="/static/tg-attach.svg" alt="첨부"> ${att.filename} `;
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-ghost attach-chip-remove";
    btn.textContent = "빼기"; btn.setAttribute("aria-label", att.filename + " 첨부 빼기");
    btn.addEventListener("click", () => {
      pendingAttachments.splice(i, 1); renderAttachChips();
    });
    chip.appendChild(btn);
    box.appendChild(chip);
  });
}
async function uploadFiles(files) {
  for (const file of files) {
    const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
    if (!ATTACH_EXTS.includes(ext)) {
      await floatingAlert("첨부할 수 없어요",
        `${file.name}: 허용되지 않는 형식이에요. 실행 파일은 올릴 수 없어요.`);
      continue;
    }
    if (file.size > 10 * 1024 * 1024) {
      await floatingAlert("첨부할 수 없어요", `${file.name}: 개당 10MB까지예요.`);
      continue;
    }
    try {
      const r = await fetch("/api/attachments", {method: "POST",
        headers: {"X-Filename": encodeURIComponent(file.name)}, body: file});
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || r.status);
      pendingAttachments.push(data.attachment);
      renderAttachChips();
    } catch (err) {
      await floatingAlert("첨부하지 못했어요", `${file.name}: ${err.message}`);
    }
  }
}
$("attach-btn").addEventListener("click", () => $("attach-input").click());
$("attach-input").addEventListener("change", async (e) => {
  await uploadFiles([...e.target.files]);
  e.target.value = "";
});
for (const ev of ["dragover", "drop"]) {
  $("room").addEventListener(ev, (e) => e.preventDefault());
}
$("room").addEventListener("drop", async (e) => {
  const files = [...(e.dataTransfer ? e.dataTransfer.files : [])];
  if (files.length) await uploadFiles(files);
});

// ---- 0.9.0 검색(FTS5) ----
async function runSearch() {
  const q = $("search-input").value.trim();
  if (!q) return;
  try {
    const cid = currentChannelId ? `&channel_id=${currentChannelId}` : "";
    const data = await api(`/api/search?q=${encodeURIComponent(q)}${cid}`);
    const ul = $("search-results");
    ul.innerHTML = "";
    $("search-input-modal").value = q;
    const roomName = (channels.find((c) => c.id === currentChannelId) || {}).name || "";
    for (const m of data.results) {
      const li = document.createElement("li");
      li.className = "search-result";
      const head = document.createElement("div"); head.className = "search-result-head";
      head.textContent = `${roomName} · ${m.author_name} · ${new Date(m.ts * 1000).toLocaleString("ko-KR")}`;
      const body = document.createElement("div"); body.className = "search-result-body";
      const idx = m.body.indexOf(q);
      if (idx >= 0) {
        body.append(document.createTextNode(m.body.slice(0, idx)));
        const mark = document.createElement("mark"); mark.textContent = q; body.appendChild(mark);
        body.append(document.createTextNode(m.body.slice(idx + q.length)));
      } else body.textContent = m.body;
      li.append(head, body);
      li.addEventListener("contextmenu", (e) => { e.preventDefault(); showRoomMenu(c, e.clientX, e.clientY); });
    li.addEventListener("click", async () => {
        $("search-dialog").close();
        if (m.channel_id && m.channel_id !== currentChannelId) {
          saveDraft(); currentChannelId = m.channel_id; resetMessages(); await loadChannels(); restoreDraft(); await poll();
        }
        const el = document.querySelector(`[data-message-id="${m.id}"]`);
        if (el) { el.scrollIntoView({block: "center"}); el.classList.add("pin-highlight");
          setTimeout(() => el.classList.remove("pin-highlight"), 2000); }
      });
      ul.appendChild(li);
    }
    $("search-empty").hidden = data.results.length > 0;
    if (!$("search-dialog").open) $("search-dialog").showModal();
  } catch (err) { await floatingAlert("검색하지 못했어요", err.message); }
}
$("search-btn").addEventListener("click", runSearch);
$("search-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); runSearch(); }
});
$("search-close").addEventListener("click", () => $("search-dialog").close());

// ---- 왼쪽 참여자·오른쪽 작업 모니터 접기/펴기(0.8.0): 접힌 상태를 기억한다 ----
function storedCollapsed(key) {
  const v = localStorage.getItem(key);
  if (v === "1") return true;
  if (v === "0") return false;
  return window.innerWidth < 1024; // 좁은 화면 기본값은 접힘(서랍으로 연다)
}
let sideCollapsed = storedCollapsed("ai-room-side-collapsed");
let statusCollapsed = storedCollapsed("ai-room-status-collapsed");
function applyPanelState() {
  const room = $("room");
  room.classList.toggle("side-collapsed", sideCollapsed);
  room.classList.toggle("status-collapsed", statusCollapsed);
  $("side").classList.toggle("open", !sideCollapsed);
  $("status").classList.toggle("open", !statusCollapsed);
  $("side-divider").innerHTML = imgIcon("more","구분선");
  $("status-divider").innerHTML = imgIcon("more","구분선");
  localStorage.setItem("ai-room-side-collapsed", sideCollapsed ? "1" : "0");
  localStorage.setItem("ai-room-status-collapsed", statusCollapsed ? "1" : "0");
}
function toggleSide() { sideCollapsed = !sideCollapsed; applyPanelState(); }
function toggleStatus() { statusCollapsed = !statusCollapsed; applyPanelState(); }
function dividerBehavior(id, toggle, cssVar, invert) {
  const el = $(id); let startX = null, moved = false;
  el.addEventListener("pointerdown", (e) => { startX = e.clientX; moved = false; el.setPointerCapture(e.pointerId); });
  el.addEventListener("pointermove", (e) => {
    if (startX === null) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 4) moved = true;
    if (moved) {
      const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue(cssVar)) || (invert ? 300 : 260);
      const next = Math.min(520, Math.max(160, cur + (invert ? -dx : dx)));
      document.documentElement.style.setProperty(cssVar, next + "px");
      localStorage.setItem("ai-room-" + cssVar, String(next));
      startX = e.clientX;
    }
  });
  el.addEventListener("pointerup", () => { if (!moved) toggle(); startX = null; });
}
for (const v of ["--side-width", "--status-width"]) {
  const saved = localStorage.getItem("ai-room-" + v);
  if (saved) document.documentElement.style.setProperty(v, saved + "px");
}
dividerBehavior("side-divider", toggleSide, "--side-width", false);
dividerBehavior("status-divider", toggleStatus, "--status-width", true);
applyPanelState();

// 메인 설정(방 전체 설정과 내 계정만) / AI 관리 전용 화면 열기
$("settings-btn").addEventListener("click", async () => {
  await loadSettings().catch(() => {});
  $("settings-dialog").showModal();
});
$("settings-close").addEventListener("click", () => $("settings-dialog").close());
$("ai-manage-btn").addEventListener("click", async () => {
  $("ai-manage-dialog").classList.add("form-closed");
  await loadAiManage().catch(() => {});
  $("ai-manage-dialog").showModal();
});
$("ai-manage-close").addEventListener("click", () => $("ai-manage-dialog").close());
// 모든 모달: ESC(기본 dialog 동작)와 바깥(배경) 클릭으로 닫기
for (const dlg of document.querySelectorAll("dialog")) {
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
}

// 비상 정지: 상단·작업 모니터 패널 버튼 모두 확인 창 '정지 실행'을 눌러야 중단
async function toggleStop() {
  if (stopped) {
    const r = await api("/api/emergency-stop", {method: "POST", body: JSON.stringify({stop: false})});
    stopped = r.emergency_stop; renderStop();
  } else {
    $("stop-dialog").showModal();
  }
}
$("stop-btn").addEventListener("click", toggleStop);
$("stop-btn-panel").addEventListener("click", toggleStop);
$("stop-cancel").addEventListener("click", () => $("stop-dialog").close());
$("stop-confirm").addEventListener("click", async () => {
  const r = await api("/api/emergency-stop", {method: "POST", body: JSON.stringify({stop: true})});
  stopped = r.emergency_stop; renderStop(); renderTyping();
  $("stop-dialog").close();
});

// ---- AI 관리(주인만): AI 목록·AI 추가·AI별 설정 / 메인 설정: 방 전체+내 계정 ----
let adminParticipants = [], editingId = null, providers = [];
function updateKeyLink() {
  const prov = providers.find((v) => v.id === $("pf-provider").value);
  const link = $("pf-key-link");
  if (prov && prov.key_url) {
    link.href = prov.key_url;
    link.textContent = `키가 없으면 여기서 키 만들기 (${prov.label})`;
    $("pf-key-link-row").hidden = false;
  } else {
    $("pf-key-link-row").hidden = true;
  }
}
function bridgePromptText() {
  const name = $("pf-name").value.trim() || "(AI 이름)";
  const mention = $("pf-mention").value.trim() || name;
  return [
    `너는 ai-room AI 단톡방에 비서형(전달 다리) AI '${name}'(@${mention})으로 초대됐어.`,
    "아래 순서대로 연결해 줘.",
    "1. 연결 토큰은 시스템이 자동으로 준비하니 따로 받을 필요 없어.",
    "2. 작업 조회: GET /api/bridge/tasks (헤더 X-Bridge-Token: 시스템이 준 토큰)",
    "3. 새 작업이 오면 내용을 읽고 답을 만들어.",
    "4. 답 게시: POST /api/bridge/tasks/<작업번호>/reply, 본문 {\"body\": \"답 내용\"} (같은 헤더)",
    "5. 토큰은 다른 사람이나 방 글에 적지 마. 연결이 되면 주인에게 됐다고 알려 줘.",
  ].join("\n");
}
function updateBridgePrompt() { $("bridge-prompt").value = bridgePromptText(); }
function pfKindRows() {
  const apiKind = $("pf-kind").value === "api";
  document.querySelectorAll(".add-kind-card").forEach((b)=>b.addEventListener("click",()=>$("ai-manage-dialog").classList.remove("form-closed")));
$("add-api-btn").setAttribute("aria-pressed", apiKind ? "true" : "false");
  $("add-bridge-btn").setAttribute("aria-pressed", apiKind ? "false" : "true");
  $("pf-provider-row").hidden = !apiKind;
  $("pf-model-row").hidden = !apiKind;
  $("pf-key-row").hidden = !apiKind;
  if (!apiKind) $("pf-key-link-row").hidden = true; else updateKeyLink();
  $("pf-bridge-row").hidden = apiKind;
  $("pf-token").hidden = apiKind || !editingId;
  if (!apiKind) updateBridgePrompt();
}
$("pf-kind").addEventListener("change", pfKindRows);
$("pf-provider").addEventListener("change", updateKeyLink);
for (const id of ["pf-name", "pf-mention"]) $(id).addEventListener("input", updateBridgePrompt);
// AI 추가 카드: 고른 연결 방식으로 새 AI 입력칸을 연다
function startAdd(kind) {
  fillForm(null);
  $("pf-kind").value = kind;
  pfKindRows();
  $("pf-id").focus();
}
$("add-api-btn").addEventListener("click", () => startAdd("api"));
$("add-bridge-btn").addEventListener("click", () => startAdd("bridge"));
// 버튼: '프롬프트 복사', 비서를 불러들이는 문구를 클립보드에 복사한다
$("bridge-prompt-copy").addEventListener("click", async () => {
  updateBridgePrompt();
  const text = $("bridge-prompt").value;
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) { // 클립보드 권한이 없으면 선택해서 직접 복사하게 한다
    $("bridge-prompt").select();
    document.execCommand("copy");
  }
  $("bridge-prompt-copied").textContent = "복사했습니다. 비서에게 붙여넣으세요.";
});
function fillForm(p) {
  if (p) $("ai-manage-dialog").classList.remove("form-closed");
  $("pf-delete").hidden = !p;
  editingId = p ? p.id : null;
  $("pf-form-title").textContent = p ? `AI 설정 — ${p.name}` : "AI 설정 — 새 AI";
  $("pf-id").value = p ? p.id : "";
  $("pf-id").disabled = !!p;
  $("pf-name").value = p ? p.name : "";
  $("pf-mention").value = p ? (p.mention_name || "") : "";
  $("pf-color").value = p ? (p.badge_color || brandColor(p)) : brandColor({name: $("pf-name").value}); renderPalette();
  $("pf-kind").value = p && p.kind === "bridge" ? "bridge" : "api";
  if (p && p.provider) $("pf-provider").value = p.provider;
  $("pf-model").value = p ? (p.model || "") : "";
  $("pf-key").value = "";  // 키는 다시 표시하지 않는다
  $("pf-key").placeholder = p && p.has_api_key
    ? "키 저장됨 — 바꿀 때만 입력(시험 호출 후 저장)" : "시험 호출 후 암호화 저장, 다시 표시 안 됨";
  $("pf-prompt").value = p ? (p.role_prompt || "") : "";
  $("pf-password").value = "";
  $("pf-active").checked = p ? !!p.active : true;
  $("pf-temperature").value = p && p.temperature != null ? (p.temperature < 0.5 ? "0.3" : p.temperature > 0.95 ? "1.2" : "0.7") : "0.7";
  $("pf-memory-scope").value = p ? (p.memory_scope || "recent") : "recent";
  $("pf-memory-count").value = p ? (p.memory_count || 20) : 20;
  $("admin-error").textContent = "";
  $("bridge-prompt-copied").textContent = "";
  pfKindRows();
}
async function loadSettings() {
  // 메인 설정은 방 전체 설정과 내 계정만 다룬다.
  $("room-setting-name").value = me ? (me.room_name || "") : "";
  $("room-setting-version").value = APP_VERSION;
  if (me) {
    $("my-name").value = me.name; $("my-id").value = me.id;
    $("my-mention").value = me.mention_name || me.name;
    $("my-color").value = me.badge_color || "#364571";
  }
}
async function loadAiManage() {
  if (!me || me.role !== "owner") return;
  const data = await api("/api/admin/participants");
  adminParticipants = data.participants;
  providers = data.providers || [];
  $("secret-warning").textContent = (data.secret_configured ? "" : "AI_ROOM_SECRET이 없습니다. ")
    + data.secret_warning;
  const sel = $("pf-provider");
  const keep = sel.value;
  sel.innerHTML = "";
  for (const prov of providers) {
    const opt = document.createElement("option");
    opt.value = prov.id; opt.textContent = `${prov.label} (${prov.default_model})`;
    sel.appendChild(opt);
  }
  if (keep) sel.value = keep;
  const ul = $("admin-list");
  ul.innerHTML = "";
  for (const p of adminParticipants) {
    if (p.role === "owner") continue; // 주인 계정은 메인 설정에서 다룬다
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-secondary admin-item";
    btn.setAttribute("aria-pressed", p.id === editingId ? "true" : "false");
    const text = document.createElement("span");
    text.className = "admin-item-text";
    const title = document.createElement("b");
    title.textContent = `${p.name} @${p.mention_name || p.name}`;
    const sub = document.createElement("small");
    sub.textContent = (p.kind === "api"
      ? `${p.provider}/${p.model}${p.has_api_key ? " · 키 있음" : " · 키 없음"}`
      : `전달 다리${p.has_bridge_token ? " · 토큰 있음" : " · 토큰 없음"}`) +
      (p.active ? "" : " · 비활성");
    text.append(title, sub);
    // AI 관리에서는 대표 이미지를 크게, 연결 방식 배지를 함께 표시한다
    btn.append(avatarEl(p, "lg"), text, badgeEl(p));
    btn.addEventListener("click", () => fillForm(p));
    li.appendChild(btn);
    ul.appendChild(li);
  }
  fillForm(adminParticipants.find((p) => p.id === editingId && p.role !== "owner") || null);
  renderRoomInvite();
}
function renderRoomInvite() {
  const cur = channels.find((c) => c.id === currentChannelId);
  $("invite-room-desc").textContent = cur
    ? `'${cur.name}' 방에 없는 AI를 골라 초대하거나, 이 방 AI를 내보낼 수 있어요.`
    : "지금 방에 없는 AI를 골라 초대하거나, 이 방 AI를 내보낼 수 있어요.";
  const memberIds = new Set(participants.map((p) => p.id));
  const sel = $("invite-select");
  sel.innerHTML = "";
  for (const p of adminParticipants) {
    if (p.role === "owner" || memberIds.has(p.id)) continue;
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = `${p.name} @${p.mention_name || p.name}`;
    sel.appendChild(opt);
  }
  if (!sel.options.length) {
    const opt = document.createElement("option");
    opt.value = ""; opt.textContent = "초대할 AI가 없어요";
    sel.appendChild(opt);
  }
  $("invite-existing-btn").disabled = !sel.value;
  const ul = $("room-member-list");
  ul.innerHTML = "";
  for (const p of participants) {
    if (p.role === "owner") continue;
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = `${p.name} @${p.mention_name || p.name} (이 방)`;
    li.addEventListener("click", () => showParticipantFloating(p));
    li.addEventListener("contextmenu", (e) => { e.preventDefault(); showRemoveFloating(p); });
    li.append(span);
    ul.appendChild(li);
  }
}
$("invite-existing-btn").addEventListener("click", async () => {
  const pid = $("invite-select").value;
  if (!pid || !currentChannelId) return;
  try {
    await api(`/api/channels/${currentChannelId}/participants`,
              {method: "POST", body: JSON.stringify({participant_id: pid})});
    await loadChannels(); await loadParticipants(); await loadAiManage();
  } catch (e) { $("admin-error").textContent = "초대 실패: " + e.message; }
});
$("pf-new").addEventListener("click", () => fillForm(null));
$("pf-delete").addEventListener("click", async () => {
  if (!editingId) return;
  const p = adminParticipants.find((x) => x.id === editingId);
  const ok = await floatingConfirm("AI 삭제", `${p ? p.name : editingId}을(를) 완전히 삭제할까요? 모든 방에서 사라지고 되돌릴 수 없어요. 지난 메시지는 그대로 남아요.`, "삭제");
  if (!ok) return;
  try {
    await api(`/api/participants/${encodeURIComponent(editingId)}`, {method: "DELETE"});
    editingId = null;
    await loadParticipants(); await loadAiManage();
  } catch (e) { $("admin-error").textContent = "삭제 실패: " + e.message; }
});
$("pf-save").addEventListener("click", async () => {
  const body = {
    name: $("pf-name").value.trim(), mention_name: $("pf-mention").value.trim(),
    badge_color: $("pf-color").value, kind: $("pf-kind").value,
    provider: $("pf-provider").value, model: $("pf-model").value.trim(),
    role_prompt: $("pf-prompt").value, active: $("pf-active").checked, temperature: $("pf-temperature").value === "" ? null : Number($("pf-temperature").value), memory_scope: $("pf-memory-scope").value, memory_count: Number($("pf-memory-count").value || 20),
  };
  if ($("pf-key").value) body.api_key = $("pf-key").value;
  if ($("pf-password").value) body.password = $("pf-password").value;
  try {
    if (editingId) {
      await api(`/api/participants/${encodeURIComponent(editingId)}`,
                {method: "PATCH", body: JSON.stringify(body)});
    } else {
      body.id = $("pf-id").value.trim() || ("ai-" + Date.now().toString(36) + Math.random().toString(36).slice(2,7));
      body.channel_id = currentChannelId; // 새 AI는 지금 방에만 들어간다
      const r = await api("/api/participants", {method: "POST", body: JSON.stringify(body)});
      editingId = r.participant.id;
    }
    $("pf-key").value = ""; $("pf-password").value = "";
    await loadAiManage(); await loadParticipants();
  } catch (e) { $("admin-error").textContent = "저장 실패: " + e.message; }
});
$("pf-token").addEventListener("click", async () => {
  if (!editingId) return;
  try {
    const r = await api(`/api/participants/${encodeURIComponent(editingId)}/bridge-token`,
                        {method: "POST", body: "{}"});
    // 토큰 평문은 발급 직후 이 화면에서 1회만 표시한다
    const guide = $("bridge-guide");
    guide.hidden = false;
    guide.textContent = `토큰(1회만 표시): ${r.token_once}\n${r.guide}`;
    await loadAiManage();
  } catch (e) { $("admin-error").textContent = "토큰 발급 실패: " + e.message; }
});
$("my-save").addEventListener("click", async () => {
  try {
    const r = await api("/api/me/profile", {method: "PATCH", body: JSON.stringify({
      name: $("my-name").value.trim(), mention_name: $("my-mention").value.trim(),
      badge_color: $("my-color").value})});
    me = Object.assign({}, me, r.participant);
    $("profile-error").textContent = "저장했습니다.";
    await loadParticipants();
  } catch (e) { $("profile-error").textContent = "저장 실패: " + e.message; }
});


enter().catch(() => { /* 로그인 화면 유지 */ });

for (const [eye, input] of [["my-new-pw-eye","my-new-pw"],["my-new-pw-confirm-eye","my-new-pw-confirm"]]) {
  $(eye).addEventListener("click", () => { const el = $(input); el.type = el.type === "password" ? "text" : "password"; });
}
$("my-account-save").addEventListener("click", async () => {
  if ($("my-new-pw").value !== $("my-new-pw-confirm").value) { $("account-error").textContent = "새 비밀번호 확인이 일치하지 않습니다."; return; }
  try {
    await api("/api/me/account", {method: "PATCH", body: JSON.stringify({
      id: $("my-id").value.trim(), current_password: $("my-cur-pw").value,
      new_password: $("my-new-pw").value})});
    $("my-cur-pw").value=""; $("my-new-pw").value=""; $("my-new-pw-confirm").value="";
    $("account-error").textContent = "저장했습니다. 다음 로그인부터 새 아이디·비밀번호를 쓰세요.";
  } catch (e) { $("account-error").textContent = "저장 실패: " + e.message; }
});

$("totp-setup").addEventListener("click", async () => {
  try { const r=await api("/api/me/totp/setup",{method:"PATCH",body:JSON.stringify({current_password:$("my-cur-pw").value})});
    $("totp-secret").textContent="인증 앱에 이 키를 넣으세요: "+r.secret;
  } catch(e){ $("totp-error").textContent="실패: "+e.message; }
});
$("totp-confirm").addEventListener("click", async () => {
  try { await api("/api/me/totp/confirm",{method:"PATCH",body:JSON.stringify({code:$("totp-code").value.trim()})});
    $("totp-error").textContent="2단계 인증이 켜졌습니다.";
  } catch(e){ $("totp-error").textContent="실패: "+e.message; }
});
$("totp-disable").addEventListener("click", async () => {
  try { await api("/api/me/totp/disable",{method:"PATCH",body:JSON.stringify({current_password:$("my-cur-pw").value})});
    $("totp-error").textContent="2단계 인증이 꺼졌습니다.";
  } catch(e){ $("totp-error").textContent="실패: "+e.message; }
});

// ---- 새 버전 감지(0.4.3): 60초마다 /healthz를 확인해 버전이 바뀌면 플로팅 배너 ----
// 지금 화면 버전은 이 파일에 박힌 값이다. 서버가 새 버전으로 바뀌면 healthz 버전과 달라진다.
$("app-version").textContent = "v" + APP_VERSION;
async function checkVersion() {
  try {
    const r = await fetch("/healthz", {cache: "no-store"});
    if (!r.ok) return;
    const data = await r.json();
    if (data.version && data.version !== APP_VERSION &&
        true) {
      $("version-banner-text").textContent = `새 버전 ${data.version}`;
      $("version-banner").hidden = false;
      $("version-banner").dataset.version = data.version;
    }
  } catch (e) { /* 연결이 끊긴 동안은 배너를 띄우지 않는다 */ }
}
// 버튼: 배너 오른쪽 '새로고침', 새 버전 감지 시 눌러 페이지를 다시 불러온다
$("version-reload-btn").addEventListener("click", () => location.reload());
window.aiRoomCheckVersion = checkVersion; // ui_check 배너 점검용
checkVersion();
setInterval(checkVersion, 60000);

$("reset-btn").addEventListener("click", async () => { try { await api("/api/password-reset",{method:"POST",body:JSON.stringify({id:$("login-id").value.trim(),recovery_code:$("reset-code").value.trim(),new_password:$("reset-pw").value})}); $("login-error").textContent="비밀번호 변경 완료. 새 비밀번호 로그인"; } catch(e){ $("login-error").textContent="재설정 실패: "+e.message; } });
$("recovery-btn").addEventListener("click", async () => { try { const r=await api("/api/me/recovery-codes",{method:"POST",body:JSON.stringify({current_password:$("my-cur-pw").value})}); $("recovery-out").textContent=r.recovery_codes.join("\n"); } catch(e){ $("recovery-out").textContent="실패: "+e.message; } });
$("login-history-btn").addEventListener("click", async () => { const r=await api("/api/me/login-history"); $("login-history").innerHTML=r.history.map(x=>`<li>${new Date(x.ts*1000).toLocaleString()} ${x.ok?"성공":"실패"} ${x.device||""}</li>`).join(""); });
$("sessions-btn").addEventListener("click", async () => { const r=await api("/api/me/sessions"); $("sessions-list").innerHTML=r.sessions.map(x=>`<li>${x.current?"현재 기기":"다른 기기"} ${x.device||""}</li>`).join(""); });
$("logout-others-btn").addEventListener("click", async () => { await api("/api/me/logout-others",{method:"POST",body:"{}"}); $("sessions-list").innerHTML="<li>다른 기기 로그아웃 완료</li>"; });
$("limits-save").addEventListener("click", async () => { await api("/api/settings/limits",{method:"POST",body:JSON.stringify({consecutive_limit:Number($("consecutive-limit").value)})}); });
$("invite-link-btn").addEventListener("click", async () => { const cid=$("channel-select").value; const r=await api(`/api/channels/${cid}/invite-link`,{method:"POST",body:"{}"}); $("invite-link-out").textContent=location.origin+"/?invite="+r.invite_token; });

// ---- 1.1.0 5단계: 요약·템플릿·재질문·설치·백업/복원·무료 한도 ----
let reaskMessageId = null;
function openReask(m) {
  reaskMessageId = m.id;
  const sel = $("reask-select"); sel.innerHTML = "";
  for (const p of participants.filter((x) => x.role === "ai" && x.active && x.id !== m.author_id)) {
    const opt = document.createElement("option");
    opt.value = p.id; opt.textContent = `${p.name} @${p.mention_name || p.name}`;
    sel.appendChild(opt);
  }
  $("reask-confirm").disabled = !sel.options.length;
  $("reask-dialog").showModal();
}
$("reask-cancel").addEventListener("click", () => $("reask-dialog").close());
$("reask-confirm").addEventListener("click", async () => {
  try {
    await api(`/api/messages/${reaskMessageId}/reask`,
      {method: "POST", body: JSON.stringify({participant_id: $("reask-select").value})});
    $("reask-dialog").close(); await poll();
  } catch (err) { await floatingAlert("재질문하지 못했어요", err.message); }
});
$("summary-btn").addEventListener("click", async () => {
  if (!currentChannelId) return;
  try {
    const r = await api(`/api/channels/${currentChannelId}/summary`,
      {method: "POST", body: JSON.stringify({count: 50})});
    await poll();
    if (r.summary) renderSummaryCard(r.summary.slice(0, 3000));
  } catch (err) { await floatingAlert("요약하지 못했어요", err.message); }
});
async function loadTemplates() {
  const data = await api("/api/templates");
  const ul = $("templates-list"); ul.innerHTML = "";
  $("templates-empty").hidden = data.templates.length > 0;
  for (const t of data.templates) {
    const li = document.createElement("li"); li.className = "template-item";
    const head = document.createElement("div"); head.className = "template-head";
    const name = document.createElement("b"); name.textContent = t.name;
    const useBtn = document.createElement("button");
    useBtn.type = "button"; useBtn.className = "btn btn-secondary"; useBtn.textContent = "사용";
    useBtn.addEventListener("click", async () => {
      const r = await api(`/api/templates/${t.id}/render`, {method: "POST", body: "{}"});
      const input = $("send-input"); input.value = r.text;
      $("templates-dialog").close(); input.focus();
      const blank = r.text.indexOf("{");
      if (blank >= 0) input.setSelectionRange(blank, blank);
      autoGrowSend();
    });
    const menuBtn = document.createElement("button");
    menuBtn.type = "button"; menuBtn.className = "btn btn-ghost"; menuBtn.innerHTML = imgIcon("more","메뉴");
    menuBtn.setAttribute("aria-label", "수정·삭제");
    menuBtn.addEventListener("click", async () => {
      if (await floatingConfirm("템플릿 삭제", `'${t.name}' 템플릿을 삭제할까요?`)) {
        await api(`/api/templates/${t.id}`, {method: "DELETE"}); await loadTemplates();
      } else { $("template-name").value = t.name; $("template-body").value = t.body; }
    });
    head.append(name, useBtn, menuBtn);
    const preview = document.createElement("div"); preview.className = "template-preview";
    preview.textContent = t.body;
    li.append(head, preview); ul.appendChild(li);
  }
}
$("templates-btn").addEventListener("click", async () => {
  await loadTemplates().catch(() => {}); $("templates-dialog").showModal();
});
$("templates-close").addEventListener("click", () => $("templates-dialog").close());
$("template-save").addEventListener("click", async () => {
  try {
    await api("/api/templates", {method: "POST", body: JSON.stringify(
      {name: $("template-name").value.trim(), body: $("template-body").value.trim()})});
    $("template-name").value = ""; $("template-body").value = "";
    await loadTemplates();
  } catch (err) { await floatingAlert("템플릿을 저장하지 못했어요", err.message); }
});
$("install-btn").addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt["prompt"]();
  await deferredInstallPrompt.userChoice.catch(() => {});
  deferredInstallPrompt = null; $("install-btn").hidden = true;
});
$("free-limit-save").addEventListener("click", async () => {
  try {
    await api("/api/settings/limits", {method: "POST", body: JSON.stringify({
      free_daily_calls: Number($("free-daily-calls").value),
      free_daily_tokens: Number($("free-daily-tokens").value)})});
    $("backup-state").textContent = "무료 한도를 저장했습니다.";
  } catch (err) { $("backup-state").textContent = "무료 한도 저장 실패: " + err.message; }
});
$("backup-btn").addEventListener("click", () => { location.href = "/api/backup"; });
$("restore-btn").addEventListener("click", async () => {
  const file = $("restore-input").files[0];
  if (!file) { $("backup-state").textContent = "복원 파일 선택 필요"; return; }
  const ok = await floatingConfirm("복원 실행",
    "지금 DB와 첨부를 백업 파일 내용으로 되돌릴까요?", "복원 실행");
  if (!ok) return;
  try {
    const r = await fetch("/api/restore", {method: "POST", body: file});
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || r.status);
    $("backup-state").textContent = "복원 완료. 새로고침";
    location.reload();
  } catch (err) { $("backup-state").textContent = "복원 실패: " + err.message; }
});

$("room-add-btn").addEventListener("click", () => $("channel-add-btn").click());
$("participants-toggle").addEventListener("click", () => {
  const body = document.querySelector("#side .panel-body");
  body.hidden = !body.hidden;
  $("participants-toggle").innerHTML = imgIcon("down","참여자");
});

$("search-btn-modal").addEventListener("click", () => { $("search-input").value = $("search-input-modal").value; runSearch(); });

$("typing-work").addEventListener("click", () => {
  document.getElementById("room").classList.remove("status-collapsed");
});

function renderSummaryCard(text) {
  const card = document.createElement("article");
  card.className = "msg summary-card";
  const head = document.createElement("div"); head.className = "summary-head";
  const badge = document.createElement("span"); badge.className = "summary-badge"; badge.textContent = "요약";
  const time = document.createElement("span"); time.textContent = new Date().toLocaleString("ko-KR");
  const menu = document.createElement("button");
  menu.type = "button"; menu.className = "btn btn-ghost"; menu.innerHTML = imgIcon("more","메뉴");
  menu.setAttribute("aria-label", "요약 다시 만들기"); menu.title = "요약 다시 만들기";
  menu.addEventListener("click", () => $("summary-btn").click());
  head.append(badge, time, menu);
  const body = document.createElement("div"); body.className = "summary-body";
  body.textContent = text;
  card.append(head, body);
  if (text.split("\n").length > 10) {
    body.classList.add("collapsed");
    const toggle = document.createElement("button");
    toggle.type = "button"; toggle.className = "btn btn-ghost summary-toggle"; toggle.textContent = "펴기";
    toggle.addEventListener("click", () => {
      body.classList.toggle("collapsed");
      toggle.textContent = body.classList.contains("collapsed") ? "펴기" : "접기";
    });
    card.appendChild(toggle);
  }
  $("messages").appendChild(card);
  card.scrollIntoView({block: "end"});
}

function showImageLarge(att) {
  const dlg = document.createElement("dialog"); dlg.className = "modal image-large";
  const close = document.createElement("button");
  close.type = "button"; close.className = "btn btn-ghost image-large-close"; close.innerHTML = imgIcon("close","닫기");
  close.setAttribute("aria-label", "닫기");
  const img = document.createElement("img"); img.src = att.download_url; img.alt = att.filename;
  close.addEventListener("click", () => { dlg.close(); dlg.remove(); });
  dlg.append(close, img); document.body.appendChild(dlg); dlg.showModal();
}

$("participants-empty-manage")?.addEventListener("click", () => $("ai-manage-btn")?.click());

// 1.1.55 참여자 패널·테마
$("participants-btn")?.addEventListener("click", () => {
  const head = document.querySelector(".participants-head");
  const body = document.querySelector(".participants-body");
  const open = head.hidden;
  head.hidden = !open; body.hidden = !open;
});
$("room-name")?.addEventListener("click", () => $("participants-btn")?.click());
const THEMES = [["dark","tg-moon","다크"],["light","tg-sun","라이트"],["auto","tg-moon","시스템 자동"]];
function applyTheme(name) {
  const eff = name === "auto"
    ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : name;
  document.documentElement.dataset.theme = eff;
  const cur = THEMES.find((x) => x[0] === name) || THEMES[0];
  const btn = $("theme-btn");
  if (btn) { btn.innerHTML = `<img class="tg-icon" src="/static/${cur[1]}.svg" alt="테마">`; btn.setAttribute("aria-label", "현재 테마: " + cur[2]); }
  localStorage.setItem("airoom-theme", name);
}
applyTheme(localStorage.getItem("airoom-theme") || "dark");
$("theme-btn")?.addEventListener("click", () => {
  const cur = localStorage.getItem("airoom-theme") || "dark";
  const next = THEMES[(THEMES.findIndex((x) => x[0] === cur) + 1) % THEMES.length][0];
  applyTheme(next);
});

$("logout-btn")?.addEventListener("click", async () => {
  await api("/api/logout", {method: "POST", body: "{}"}).catch(() => {});
  location.reload();
});

function showRoomMenu(c, x, y) {
  const menu = $("room-menu"); menu.innerHTML = ""; menu.hidden = false;
  menu.style.left = x + "px"; menu.style.top = y + "px";
  const items = [["<img class=\"tg-icon\" src=\"/static/tg-folder.svg\" alt=\"폴더\">","방 열기", async () => { currentChannelId = c.id; resetMessages(); await loadChannels(); await poll(); }],
    ["<img class=\"tg-icon\" src=\"/static/tg-unread.svg\" alt=\"읽지 않음\">","읽지 않음으로 표시", () => {}], ["<img class=\"tg-icon\" src=\"/static/tg-pin.svg\" alt=\"고정\">","고정", () => {}], ["<img class=\"tg-icon\" src=\"/static/tg-mute.svg\" alt=\"알림 끄기\">","알림 끄기", () => {}],
    ["<img class=\"tg-icon\" src=\"/static/tg-archive.svg\" alt=\"보관\">", (JSON.parse(localStorage.getItem("airoom-archived") || "[]").includes(c.id) ? "보관 해제" : "보관"), async () => {
      const set = new Set(JSON.parse(localStorage.getItem("airoom-archived") || "[]"));
      if (set.has(c.id)) set.delete(c.id); else set.add(c.id);
      localStorage.setItem("airoom-archived", JSON.stringify([...set]));
      if (!set.size) window._archView = false;
      await loadChannels();
    }], ["<img class=\"tg-icon\" src=\"/static/tg-flag.svg\" alt=\"신고\">","신고하기", () => {}]];
  if (me && me.role === "owner") items.push(["<img class=\"tg-icon\" src=\"/static/tg-delete.svg\" alt=\"삭제\">","방 삭제", async () => {
    if (await floatingConfirm("방 삭제", `'${c.name}' 방을 삭제할까요?`)) {
      await api(`/api/channels/${c.id}`, {method: "DELETE"}); await loadChannels(); await poll();
    }
  }]);
  for (const [icon, label, fn] of items) {
    const b = document.createElement("button"); b.type = "button";
    b.className = "room-menu-item" + (label === "방 삭제" ? " danger" : "");
    b.innerHTML = icon + " " + label;
    b.addEventListener("click", async () => { menu.hidden = true; await fn(); });
    menu.appendChild(b);
  }
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + "px";
}
document.addEventListener("click", (e) => { if (!$("room-menu")?.contains(e.target)) $("room-menu").hidden = true; });
$("room-search")?.addEventListener("input", (e) => {
  const q = e.target.value.trim();
  for (const li of document.querySelectorAll(".room-item"))
    li.hidden = q && !li.textContent.includes(q);
});

// 1.1.55 봇 명령 팝업
$("send-input").addEventListener("input", () => {
  const box=$("command-box"), v=$("send-input").value;
  if (!v.startsWith("/")) { box.hidden=true; return; }
  box.innerHTML="";
  for (const [cmd,desc] of [["/시작","봇 시작"],["/도움","도움말 보기"]]) {
    if (!cmd.startsWith(v)) continue;
    const row=document.createElement("button"); row.type="button"; row.className="command-row";
    row.innerHTML=`<span class="command-name">${cmd}</span><span class="command-desc">${desc}</span>`;
    row.addEventListener("click",()=>{ $("send-input").value=cmd; box.hidden=true; $("send-input").focus(); });
    box.appendChild(row);
  }
  box.hidden=!box.children.length;
});

// 1.1.55 폴더
$("folder-btn").addEventListener("click",()=>{ $("folder-panel").hidden=false; $("room-list").hidden=true; });
$("folder-back").addEventListener("click",()=>{ $("folder-panel").hidden=true; $("room-list").hidden=false; });
$("folder-new").addEventListener("click",()=>{ $("folder-panel").hidden=true; $("folder-create").hidden=false; });
$("folder-create-back").addEventListener("click",()=>{ $("folder-create").hidden=true; $("folder-panel").hidden=false; });

// 1.1.55 저장한 메시지
$("saved-row")?.addEventListener("click", () => {
  const saved = JSON.parse(localStorage.getItem("airoom-saved") || "[]");
  $("saved-count").textContent = `글 ${saved.length}개`;
  $("saved-empty").hidden = saved.length > 0;
  if (saved.length) {
    $("messages").innerHTML = saved.map((x) => `<div class="msg own"><div class="bubble"><small>전달됨 · ${x.from}</small><p></p><button type="button" class="btn btn-ghost saved-del">삭제</button></div></div>`).join("");
    [...$("messages").querySelectorAll(".saved-del")].forEach((b,i)=>b.addEventListener("click",async()=>{ if(await floatingConfirm("메시지 삭제","이 메시지를 삭제할까요?","삭제")){ const sv=JSON.parse(localStorage.getItem("airoom-saved")||"[]"); sv.splice(i,1); localStorage.setItem("airoom-saved",JSON.stringify(sv)); $("saved-row").click(); } }));
    [...$("messages").querySelectorAll("p")].forEach((el,i)=>{ el.textContent = saved[i].body; });
  }
});

// 1.1.65 이모지 패널: 분류·검색·스티커·GIF 실제 동작, 밖 클릭·Esc·토글 닫기
const EMOJI_DATA = [
  ["😀","웃음 기쁨 얼굴","face"],["😂","눈물 웃음 기쁨","face"],["😊","미소 기쁨 인사","face"],["😍","사랑 하트 눈","face"],
  ["🤔","생각 궁금","face"],["😴","잠 졸림 슬픔","face"],["😎","멋짐 선글라스","face"],["🥳","축하 파티 기쁨","face"],
  ["😢","눈물 슬픔","face"],["😡","화남 분노","face"],["🥰","사랑 행복","face"],["😘","뽀뽀 사랑 인사","face"],
  ["👍","좋아요 찬성 손","hand"],["👏","박수 축하 손","hand"],["🙏","부탁 감사 인사 손","hand"],["👋","인사 손 흔들기","hand"],
  ["✌️","브이 승리 손","hand"],["🤝","악수 합의 손","hand"],["💪","힘 응원 손","hand"],["👀","눈 보기 주목","hand"],
  ["❤️","사랑 하트","heart"],["💙","파란 하트 사랑","heart"],["💚","초록 하트 사랑","heart"],["💛","노란 하트 사랑","heart"],
  ["💜","보라 하트 사랑","heart"],["🖤","검은 하트","heart"],["🌙","달 밤","nature"],["☀️","해 낮","nature"],
  ["⭐","별","nature"],["🌸","꽃 봄 사랑","nature"],["🐶","강아지 동물","nature"],["🐱","고양이 동물","nature"],
  ["🍎","사과 음식","food"],["🍓","딸기 음식 사랑","food"],["🍕","피자 음식","food"],["🍔","햄버거 음식","food"],
  ["☕","커피 음식 인사","food"],["🍰","케이크 축하 음식","food"],["🎁","선물 축하 사물","object"],["🎈","풍선 축하 사물","object"],
  ["📷","카메라 사진 사물","object"],["💡","전구 아이디어 사물","object"],["🔍","검색 돋보기 사물","object"],["🎉","축하 파티 폭죽","symbol"],
  ["💯","백점 완벽 축하","symbol"],["✨","반짝 축하","symbol"],["✅","확인 완료 기호","symbol"],["❓","질문 기호","symbol"],
];
const STICKER_DATA = [
  ["😀","기쁨"],["😍","사랑"],["😡","화남"],["😢","슬픔"],["🥳","축하"],["👋","인사"],["👍","좋아요"],["🙏","감사"],
  ["🎉","파티"],["❤️","하트"],["🔥","인기"],["😴","졸림"],
];
const GIF_DATA = STICKER_DATA;
let emojiTab = "emoji", emojiCat = "all", emojiMood = "";
function emojiMatches(name, cat) {
  const q = $("emoji-search").value.trim();
  if (emojiCat !== "all" && cat && cat !== emojiCat) return false;
  if (emojiMood && !name.includes(emojiMood)) return false;
  return !q || name.includes(q);
}
function insertAtCursor(text) {
  const input = !$("full-editor").hidden ? $("editor-input") : $("send-input");
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = input.value.slice(0, start) + text + input.value.slice(end);
  input.focus();
  input.selectionStart = input.selectionEnd = start + text.length;
  input.dispatchEvent(new Event("input", {bubbles: true}));
}
async function sendPanelMessage(body, attachmentIds = []) {
  const payload = {body, channel_id: currentChannelId,
    reply_to_id: replyTo ? replyTo.id : null, attachment_ids: attachmentIds};
  if (!navigator.onLine) queueOffline(payload);
  else {
    try { await api("/api/messages", {method: "POST", body: JSON.stringify(payload)}); }
    catch (err) { if (err.status) throw err; queueOffline(payload); }
  }
  clearReplyEdit(); closeEmojiPanel(); await poll();
}
function drawEmojiCanvas(emoji, size, dy = 0) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const x = c.getContext("2d");
  x.clearRect(0, 0, size, size);
  x.font = `${Math.round(size * 0.78)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(emoji, size / 2, size / 2 + dy);
  return c;
}
async function uploadPanelFile(file) {
  const r = await fetch("/api/attachments", {method: "POST",
    headers: {"X-Filename": encodeURIComponent(file.name)}, body: file});
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.status);
  return data.attachment.id;
}
async function sendSticker(emoji, label) {
  try {
    const blob = await new Promise((res) => drawEmojiCanvas(emoji, 256).toBlob(res, "image/png"));
    const id = await uploadPanelFile(new File([blob], `스티커-${label}.png`, {type: "image/png"}));
    await sendPanelMessage("", [id]);
  } catch (err) { await floatingAlert("스티커를 보내지 못했어요", err.message); }
}
// 최소 GIF89a 인코더: 캔버스 프레임을 3-3-2 팔레트로 양자화해 실제 GIF 첨부를 만든다.
function encodeGif(frames, size, delayCs = 18) {
  const bytes = [];
  const push = (...v) => bytes.push(...v);
  const text = (s) => { for (const ch of s) push(ch.charCodeAt(0)); };
  text("GIF89a"); push(size & 255, size >> 8, size & 255, size >> 8, 0xF7, 0, 0);
  for (let i = 0; i < 256; i++) push((i >> 5) * 36, ((i >> 2) & 7) * 36, (i & 3) * 85);
  push(0x21, 0xFF, 11); text("NETSCAPE2.0"); push(3, 1, 0, 0, 0);
  for (const frame of frames) {
    const px = frame.getContext("2d").getImageData(0, 0, size, size).data;
    const idx = new Uint8Array(size * size);
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const a = px[i + 3] / 255;
      const r = Math.round(px[i] * a + 255 * (1 - a));
      const g = Math.round(px[i + 1] * a + 255 * (1 - a));
      const b = Math.round(px[i + 2] * a + 255 * (1 - a));
      idx[j] = ((r >> 5) << 5) | ((g >> 5) << 2) | (b >> 6);
    }
    push(0x21, 0xF9, 4, 0, delayCs & 255, delayCs >> 8, 0, 0);
    push(0x2C, 0, 0, 0, 0, size & 255, size >> 8, size & 255, size >> 8, 0, 8);
    // LZW (최소 코드 크기 8)
    const out = []; let cur = 0, bits = 0;
    const emit = (code, width) => { cur |= code << bits; bits += width;
      while (bits >= 8) { out.push(cur & 255); cur >>= 8; bits -= 8; } };
    let dict = new Map(), next = 258, width = 9;
    const reset = () => { dict = new Map(); next = 258; width = 9; };
    emit(256, width);
    let prefix = [idx[0]];
    for (let i = 1; i < idx.length; i++) {
      const k = idx[i], key = prefix.concat(k).join(",");
      if (dict.has(key)) { prefix.push(k); continue; }
      emit(prefix.length === 1 ? prefix[0] : dict.get(prefix.join(",")), width);
      dict.set(key, next++);
      if (next > (1 << width) && width < 12) width++;
      if (next > 4094) { emit(256, width); reset(); }
      prefix = [k];
    }
    emit(prefix.length === 1 ? prefix[0] : dict.get(prefix.join(",")), width);
    emit(257, width);
    if (bits > 0) out.push(cur & 255);
    for (let i = 0; i < out.length; i += 255) {
      const chunk = out.slice(i, i + 255); push(chunk.length, ...chunk);
    }
    push(0);
  }
  push(0x3B);
  return new Blob([new Uint8Array(bytes)], {type: "image/gif"});
}
async function sendGif(emoji, label) {
  try {
    const frames = [-8, 0, 8, 0].map((dy) => drawEmojiCanvas(emoji, 128, dy));
    const blob = encodeGif(frames, 128);
    const id = await uploadPanelFile(new File([blob], `GIF-${label}.gif`, {type: "image/gif"}));
    await sendPanelMessage("", [id]);
  } catch (err) { await floatingAlert("GIF를 보내지 못했어요", err.message); }
}
function renderEmojiPanel() {
  const grid = $("emoji-grid"), stickers = $("sticker-grid"), gifs = $("gif-grid");
  grid.innerHTML = ""; stickers.innerHTML = ""; gifs.innerHTML = "";
  let shown = 0;
  for (const [emoji, name, cat] of EMOJI_DATA) {
    if (!emojiMatches(name, cat)) continue;
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn btn-ghost emoji-cell"; b.textContent = emoji;
    b.title = name; b.setAttribute("aria-label", name);
    b.addEventListener("click", () => insertAtCursor(emoji));
    grid.appendChild(b); shown++;
  }
  for (const [emoji, label] of STICKER_DATA) {
    if (!emojiMatches(label, null)) continue;
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn btn-ghost sticker-cell";
    b.innerHTML = `<span class="sticker-art">${emoji}</span><small>${label}</small>`;
    b.setAttribute("aria-label", `스티커 ${label} 보내기`);
    b.addEventListener("click", () => sendSticker(emoji, label));
    stickers.appendChild(b); if (emojiTab === "sticker") shown++;
  }
  for (const [emoji, label] of GIF_DATA) {
    if (!emojiMatches(label, null)) continue;
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn btn-ghost gif-cell";
    b.innerHTML = `<span class="gif-art">${emoji}</span><small>GIF ${label}</small>`;
    b.setAttribute("aria-label", `GIF ${label} 보내기`);
    b.addEventListener("click", () => sendGif(emoji, label));
    gifs.appendChild(b); if (emojiTab === "gif") shown++;
  }
  grid.hidden = emojiTab !== "emoji";
  stickers.hidden = emojiTab !== "sticker";
  gifs.hidden = emojiTab !== "gif";
  $("emoji-empty").hidden = shown > 0;
  document.querySelectorAll(".emoji-tab").forEach((t) =>
    t.setAttribute("aria-selected", t.dataset.tab === emojiTab ? "true" : "false"));
  document.querySelectorAll(".emoji-cat").forEach((t) =>
    t.setAttribute("aria-selected", t.dataset.cat === emojiCat ? "true" : "false"));
  document.querySelectorAll(".emoji-mood").forEach((t) =>
    t.classList.toggle("on", t.dataset.mood === emojiMood));
}
function positionEmojiPanel() {
  const panel = $("emoji-panel"), btn = $("emoji-btn");
  if (panel.hidden || !btn) return;
  const r = btn.getBoundingClientRect();
  const width = Math.min(400, window.innerWidth - 16);
  panel.style.width = width + "px";
  panel.style.left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)) + "px";
  panel.style.right = "auto";
  const formTop = $("send-form").getBoundingClientRect().top;
  panel.style.bottom = Math.max(8, window.innerHeight - formTop + 8) + "px";
  panel.style.maxHeight = Math.max(220, formTop - 16) + "px";
}
function closeEmojiPanel() {
  $("emoji-panel").hidden = true;
  $("emoji-btn")?.setAttribute("aria-expanded", "false");
}
$("emoji-btn")?.addEventListener("click", () => {
  const panel = $("emoji-panel");
  if (!panel.hidden) { closeEmojiPanel(); return; }
  panel.hidden = false;
  $("emoji-btn").setAttribute("aria-expanded", "true");
  renderEmojiPanel(); positionEmojiPanel();
});
document.querySelectorAll(".emoji-tab").forEach((t) => t.addEventListener("click", () => {
  emojiTab = t.dataset.tab; renderEmojiPanel(); positionEmojiPanel();
}));
document.querySelectorAll(".emoji-cat").forEach((t) => t.addEventListener("click", () => {
  emojiCat = t.dataset.cat; emojiTab = "emoji"; renderEmojiPanel(); positionEmojiPanel();
}));
document.querySelectorAll(".emoji-mood").forEach((t) => t.addEventListener("click", () => {
  emojiMood = emojiMood === t.dataset.mood ? "" : t.dataset.mood;
  renderEmojiPanel(); positionEmojiPanel();
}));
$("emoji-search")?.addEventListener("input", () => { renderEmojiPanel(); positionEmojiPanel(); });
document.addEventListener("pointerdown", (e) => {
  const panel = $("emoji-panel");
  if (!panel.hidden && !panel.contains(e.target) && !$("emoji-btn").contains(e.target)) closeEmojiPanel();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("emoji-panel").hidden) { closeEmojiPanel(); $("emoji-btn")?.focus(); }
});
window.addEventListener("resize", positionEmojiPanel);
$("emoji-clear")?.addEventListener("click", () => {
  const input = $("send-input");
  const end = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, end);
  const parts = typeof Intl !== "undefined" && Intl.Segmenter
    ? [...new Intl.Segmenter("ko", {granularity: "grapheme"}).segment(before)].map((s) => s.segment)
    : [...before];
  parts.pop();
  input.value = parts.join("") + input.value.slice(end);
  input.focus();
  input.selectionStart = input.selectionEnd = parts.join("").length;
  input.dispatchEvent(new Event("input", {bubbles: true}));
});

// 1.1.55 연락처
$("contacts-row")?.addEventListener("click",()=>{for(const s of ["room-list","saved-row","contacts-row","room-search","folder-tabs"]) $(s).hidden=true;document.querySelector(".room-list-head").hidden=true;$("contacts-panel").hidden=false;document.body.classList.add("contacts-open");});
$("contacts-back")?.addEventListener("click",()=>{document.body.classList.remove("contacts-open");$("contacts-panel").hidden=true;for(const s of ["room-list","saved-row","contacts-row","room-search"]) $(s).hidden=false;document.querySelector(".room-list-head").hidden=false;});
$("contacts-add")?.addEventListener("click",()=>$("contact-dialog").showModal());
$("contact-close")?.addEventListener("click",()=>$("contact-dialog").close());
$("contact-cancel")?.addEventListener("click",()=>$("contact-dialog").close());
for(const id of ["contact-name","contact-phone"]) $(id)?.addEventListener("input",()=>{$("contact-save").disabled=!($("contact-name").value&&$("contact-phone").value);});

// 1.1.61 메시지·지식·할일 탭, 지식(방 규칙·메모·링크) 저장
let currentTab = "messages", knowledgeLoadedChannel = null;
function setRoomTab(tab) {
  currentTab = tab;
  for (const b of document.querySelectorAll(".room-tab")) {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on); b.setAttribute("aria-selected", on ? "true" : "false");
  }
  const msg = tab === "messages";
  $("messages").hidden = !msg;
  $("messages-empty").hidden = !msg || $("messages").children.length > 0 || !currentChannelId;
  $("send-form").hidden = !msg;
  if (!msg) { $("typing").hidden = true; $("pin-bar").hidden = true; $("saved-empty").hidden = true; }
  $("knowledge-panel").hidden = tab !== "knowledge";
  $("todo-panel").hidden = tab !== "todo";
  if (tab === "knowledge") loadKnowledge();
}
for (const b of document.querySelectorAll(".room-tab"))
  b.addEventListener("click", () => setRoomTab(b.dataset.tab));
function knowledgeItemEl(item, isLink) {
  const li = document.createElement("li"); li.className = "knowledge-item";
  const main = document.createElement("span"); main.className = "knowledge-item-main";
  const title = document.createElement("b"); title.textContent = item.title; main.appendChild(title);
  if (isLink) {
    const a = document.createElement("a"); a.href = item.url; a.textContent = item.url;
    a.target = "_blank"; a.rel = "noopener noreferrer"; main.appendChild(a);
  } else {
    const body = document.createElement("span"); body.textContent = item.body; main.appendChild(body);
  }
  const del = document.createElement("button"); del.type = "button";
  del.className = "btn btn-ghost knowledge-delete"; del.setAttribute("aria-label", "삭제");
  del.innerHTML = '<img class="tg-icon" src="/static/tg-delete.svg" alt="">삭제';
  del.addEventListener("click", async () => {
    await api(`/api/knowledge/${item.id}`, {method: "DELETE"}); loadKnowledge(true);
  });
  li.append(main, del); return li;
}
async function loadKnowledge(force) {
  if (!currentChannelId) return;
  if (!force && knowledgeLoadedChannel === currentChannelId && $("knowledge-rule").value) return;
  const data = await api(`/api/channels/${currentChannelId}/knowledge`);
  knowledgeLoadedChannel = currentChannelId;
  $("knowledge-rule").value = data.rule || "";
  const ml = $("memo-list"); ml.innerHTML = "";
  for (const m of data.memos || []) ml.appendChild(knowledgeItemEl(m, false));
  const ll = $("link-list"); ll.innerHTML = "";
  for (const l of data.links || []) ll.appendChild(knowledgeItemEl(l, true));
}
$("knowledge-rule-save")?.addEventListener("click", async () => {
  if (!currentChannelId) return;
  await api(`/api/channels/${currentChannelId}/knowledge`, {method: "POST",
    body: JSON.stringify({kind: "rule", body: $("knowledge-rule").value})});
  $("knowledge-rule-state").textContent = "저장됨"; loadKnowledge(true);
});
$("memo-add")?.addEventListener("click", async () => {
  if (!currentChannelId) return;
  await api(`/api/channels/${currentChannelId}/knowledge`, {method: "POST",
    body: JSON.stringify({kind: "memo", title: $("memo-title").value, body: $("memo-body").value})});
  $("memo-title").value = ""; $("memo-body").value = ""; loadKnowledge(true);
});
$("link-add")?.addEventListener("click", async () => {
  if (!currentChannelId) return;
  await api(`/api/channels/${currentChannelId}/knowledge`, {method: "POST",
    body: JSON.stringify({kind: "link", title: $("link-title").value, url: $("link-url").value})});
  $("link-title").value = ""; $("link-url").value = ""; loadKnowledge(true);
});
setInterval(() => {
  if (currentTab === "knowledge" && currentChannelId && knowledgeLoadedChannel !== currentChannelId)
    loadKnowledge(true);
}, 1000);

// 1.1.63 연필 메뉴·새 그룹(참가자 추가)·새 채널·새 메시지·새 연락처
// 아이콘 출처: static/ICONS.md (Ajaxy/telegram-tt font-icons, GPL v3)
const composeSelected = new Set();
let rowMenuTarget = null;
function composeStatus(p) {
  if (!p.active) return "비활성";
  return p.role === "ai" ? "AI · 온라인" : "온라인";
}
function composeRow(p, checkable) {
  const li = document.createElement("li");
  li.className = "compose-row"; li.dataset.participantId = p.id;
  const text = document.createElement("span"); text.className = "compose-row-text";
  const nm = document.createElement("b"); nm.textContent = p.name;
  const st = document.createElement("small"); st.textContent = composeStatus(p);
  text.append(nm, st);
  li.append(avatarEl(p, "sm"), text);
  if (checkable) {
    const chk = document.createElement("span");
    chk.className = "compose-check" + (composeSelected.has(p.id) ? " on" : "");
    chk.innerHTML = '<img class="tg-icon" src="/static/tg-check.svg" alt="">';
    chk.setAttribute("aria-hidden", "true");
    li.appendChild(chk);
    li.setAttribute("role", "checkbox");
    li.setAttribute("aria-checked", composeSelected.has(p.id) ? "true" : "false");
  }
  return li;
}
function renderComposeLists() {
  const people = (allParticipants || []).filter((p) => !me || p.id !== me.id);
  const gq = ($("new-group-search").value || "").toLowerCase();
  const gl = $("new-group-list"); gl.innerHTML = "";
  for (const p of people.filter((p) => p.name.toLowerCase().includes(gq))) {
    const li = composeRow(p, true);
    li.addEventListener("click", () => {
      composeSelected.has(p.id) ? composeSelected.delete(p.id) : composeSelected.add(p.id);
      $("new-group-next").disabled = composeSelected.size === 0;
      renderComposeLists();
    });
    gl.appendChild(li);
  }
  const mq = ($("new-message-search").value || "").toLowerCase();
  const ml = $("new-message-list"); ml.innerHTML = "";
  for (const p of people.filter((p) => p.name.toLowerCase().includes(mq))) {
    const li = composeRow(p, false);
    const menu = document.createElement("button");
    menu.type = "button"; menu.className = "btn btn-ghost compose-row-menu-btn";
    menu.setAttribute("aria-label", p.name + " 행 메뉴");
    menu.innerHTML = '<img class="tg-icon" src="/static/tg-more.svg" alt="">';
    menu.addEventListener("click", (e) => {
      e.stopPropagation(); rowMenuTarget = p;
      const m = $("new-message-row-menu"); m.hidden = false;
      m.style.top = (li.offsetTop + li.offsetHeight) + "px";
    });
    li.appendChild(menu);
    li.addEventListener("click", () => startMessageTo(p));
    ml.appendChild(li);
  }
}
function startMessageTo(p) {
  closeComposePanels();
  document.body.classList.remove("mobile-list-open");
  const input = $("send-input");
  input.value = "@" + (p.mention_name || p.name) + " " + input.value;
  input.focus();
}
const COMPOSE_HIDE = ["room-list", "saved-row", "contacts-row", "room-search", "folder-tabs", "new-contact-btn", "compose-btn"];
function showComposePanel(id) {
  for (const s of COMPOSE_HIDE) { const el = $(s); if (el) el.hidden = true; }
  document.querySelector(".room-list-head").hidden = true;
  for (const pid of ["new-group-panel", "new-channel-panel", "new-message-panel"])
    $(pid).hidden = pid !== id;
  $("compose-menu").hidden = true;
  document.body.classList.add("compose-open");
  renderComposeLists();
}
function closeComposePanels() {
  for (const pid of ["new-group-panel", "new-channel-panel", "new-message-panel"])
    $(pid).hidden = true;
  for (const s of COMPOSE_HIDE) { const el = $(s); if (el) el.hidden = false; }
  document.querySelector(".room-list-head").hidden = false;
  $("compose-menu").hidden = true;
  document.body.classList.remove("compose-open");
}
$("compose-btn")?.addEventListener("click", (e) => {
  e.stopPropagation(); $("compose-menu").hidden = !$("compose-menu").hidden;
});
document.addEventListener("click", (e) => {
  const m = $("compose-menu");
  if (m && !m.hidden && !m.contains(e.target) && e.target.id !== "compose-btn") m.hidden = true;
});
for (const b of document.querySelectorAll(".compose-item")) {
  b.addEventListener("click", () => {
    const kind = b.dataset.compose;
    if (kind === "group") { composeSelected.clear(); $("new-group-next").disabled = true;
      $("new-group-name-row").hidden = true; showComposePanel("new-group-panel"); }
    else if (kind === "channel") showComposePanel("new-channel-panel");
    else if (kind === "message") showComposePanel("new-message-panel");
    else { $("compose-menu").hidden = true; $("contact-dialog").showModal(); }
  });
}
$("new-contact-btn")?.addEventListener("click", () => $("contact-dialog").showModal());
$("new-group-back")?.addEventListener("click", closeComposePanels);
$("new-channel-back")?.addEventListener("click", closeComposePanels);
$("new-message-back")?.addEventListener("click", closeComposePanels);
$("new-channel-prev")?.addEventListener("click", closeComposePanels);
$("new-group-search")?.addEventListener("input", renderComposeLists);
$("new-message-search")?.addEventListener("input", renderComposeLists);
$("new-group-next")?.addEventListener("click", () => {
  if (!composeSelected.size) return;
  $("new-group-name-row").hidden = false; $("new-group-name").focus();
});
$("new-group-prev")?.addEventListener("click", () => { $("new-group-name-row").hidden = true; });
async function createRoomAndOpen(name, inviteIds, description) {
  const data = await api("/api/channels", {method: "POST",
    body: JSON.stringify({name, description: (description || "").trim()})});
  const inviteFailures = [];
  for (const pid of inviteIds || []) {
    try { await api(`/api/channels/${data.channel.id}/participants`,
      {method: "POST", body: JSON.stringify({participant_id: pid})}); }
    catch (e) {
      const p = (allParticipants || []).find((x) => x.id === pid);
      inviteFailures.push(`${p ? p.name : pid}: ${e.message}`);
    }
  }
  currentChannelId = data.channel.id;
  closeComposePanels(); resetMessages();
  await loadChannels(); await loadParticipants(); await poll();
  if (inviteFailures.length) {
    await floatingAlert("초대하지 못한 참가자가 있어요",
      inviteFailures.join("\n") + "\n그룹은 만들어졌어요. AI 관리에서 다시 초대할 수 있어요.");
  }
  return data.channel;
}
$("new-group-confirm")?.addEventListener("click", async () => {
  const name = $("new-group-name").value.trim(); if (!name) return;
  try { await createRoomAndOpen(name, [...composeSelected]); }
  catch (err) { await floatingAlert("그룹을 만들지 못했어요", err.message); }
});
$("new-channel-name")?.addEventListener("input", () => {
  $("new-channel-confirm").disabled = !$("new-channel-name").value.trim();
});
$("new-channel-confirm")?.addEventListener("click", async () => {
  const name = $("new-channel-name").value.trim(); if (!name) return;
  try { await createRoomAndOpen(name, [], $("new-channel-desc").value);
    $("new-channel-name").value = ""; $("new-channel-desc").value = "";
    $("new-channel-confirm").disabled = true; }
  catch (err) { await floatingAlert("채널을 만들지 못했어요", err.message); }
});
$("row-menu-send")?.addEventListener("click", () => { if (rowMenuTarget) startMessageTo(rowMenuTarget); });
$("row-menu-profile")?.addEventListener("click", () => {
  $("new-message-row-menu").hidden = true;
  if (rowMenuTarget) showParticipantFloating(rowMenuTarget);
});
// 1.1.65 모바일 입력 안내 잘림 방지
function fitSendPlaceholder() {
  $("send-input").placeholder = window.innerWidth <= 768 ? "메시지 입력" : "@멘션으로 AI를 불러 보세요";
}
window.addEventListener("resize", fitSendPlaceholder);
fitSendPlaceholder();

// 1.1.67 메시지 메뉴: 밖 클릭·Esc로 닫기(평소 숨김, hover·우클릭·길게 누르기로 표시)
document.addEventListener("click", (e) => {
  if (!e.target.closest(".msg-row")) document.querySelectorAll(".msg-row.show-actions").forEach((r) => r.classList.remove("show-actions"));
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll(".msg-row.show-actions").forEach((r) => r.classList.remove("show-actions"));
});
document.body.appendChild($("contact-dialog")); // 모바일에서 왼쪽 열이 숨겨져도 모달 표시
updateComposerButtons();

// 1.1.69 전체 편집기: 열기 버튼(입력칸 오른쪽 위, 가려짐 없음)·큰 카드·도구 줄·접기·임시 글 지우기
function openFullEditor() {
  $("editor-input").value = $("send-input").value;
  $("full-editor").hidden = false;
  $("editor-open-btn").setAttribute("aria-expanded", "true");
  $("editor-input").focus();
}
function closeFullEditor() {
  $("send-input").value = $("editor-input").value;
  $("full-editor").hidden = true;
  $("editor-open-btn").setAttribute("aria-expanded", "false");
  autoGrowSend(); saveDraft();
  $("send-input").focus();
}
function editorInsert(text) {
  const el = $("editor-input");
  const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? el.value.length;
  el.value = el.value.slice(0, s) + text + el.value.slice(e);
  el.focus(); el.setSelectionRange(s + text.length, s + text.length);
}
$("editor-open-btn")?.addEventListener("click", openFullEditor);
$("editor-collapse")?.addEventListener("click", closeFullEditor);
$("editor-clear")?.addEventListener("click", () => { $("editor-input").value = ""; $("editor-input").focus(); });
$("editor-undo")?.addEventListener("click", () => { $("editor-input").focus(); document.execCommand("undo"); });
$("editor-redo")?.addEventListener("click", () => { $("editor-input").focus(); document.execCommand("redo"); });
$("editor-send")?.addEventListener("click", () => {
  $("send-input").value = $("editor-input").value;
  $("full-editor").hidden = true;
  $("editor-open-btn").setAttribute("aria-expanded", "false");
  $("editor-input").value = "";
  updateComposerButtons();
  $("send-form").requestSubmit();
});
document.querySelectorAll("[data-editor-tool]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tool = btn.dataset.editorTool;
    if (tool === "attach") $("attach-input").click();
    else if (tool === "ai") editorInsert("@");
    else if (tool === "plus") editorInsert("\n+ ");
    else if (tool === "list") editorInsert("\n- ");
    else if (tool === "table") editorInsert("\n| 제목 | 내용 |\n| --- | --- |\n|  |  |\n");
    else if (tool === "link") editorInsert("[제목](주소)");
    else if (tool === "code") editorInsert("\n```\n\n```\n");
    else if (tool === "formula") editorInsert("$$수식$$");
    else if (tool === "emoji") $("emoji-btn").click();
  });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("full-editor").hidden && $("emoji-panel").hidden) closeFullEditor();
});
