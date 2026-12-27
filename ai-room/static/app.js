"use strict";
const $ = (id) => document.getElementById(id);
let me = null, lastId = 0, stopped = false;
let participants = [], allParticipants = [], lastDateKey = ""; // participants=이 방, all=전체
let channels = [], currentChannelId = null;
let serverTyping = []; // 서버 입력 중 상태 [{participant_id,name,remaining_sec}]
const APP_VERSION = "0.7.0"; // 지금 화면 버전(새 버전 감지 기준)

if (!localStorage.getItem("ai-room-visited")) {
  $("pwa-hint").hidden = false;
  localStorage.setItem("ai-room-visited", "1");
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");

async function api(path, opts) {
  const r = await fetch(path, Object.assign({headers: {"Content-Type": "application/json"}}, opts));
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || r.status), {status: r.status, data});
  return data;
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
  box.hidden = serverTyping.length === 0;
  box.innerHTML = "";
  if (serverTyping.length) {
    const span = document.createElement("span");
    span.className = "dots";
    span.textContent = serverTyping.map((t) => t.name).join(", ") + " 입력 중";
    box.appendChild(span);
  }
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
  $("participants-empty").hidden =
    participants.some((p) => p.role === "ai");
  const ul = $("participants");
  ul.innerHTML = "";
  for (const p of participants) {
    const li = document.createElement("li");
    const avatar = document.createElement("span");
    avatar.className = "avatar"; avatar.textContent = (p.name || "?").slice(0, 1);
    avatar.style.background = p.badge_color || "#364571";
    const name = document.createElement("span");
    name.textContent = p.name + (me && p.id === me.id ? " (나)" : "") +
      (p.active ? "" : " (비활성)");
    const badge = document.createElement("span");
    badge.className = "badge" + (p.role === "owner" ? " owner" : "");
    badge.textContent = p.role === "owner" ? "주인" : (p.kind === "api" ? "API" : "전달");
    li.append(avatar, name, badge);
    ul.appendChild(li);
  }
}

function dateKey(d) { return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate(); }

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
  const mine = me && m.author_id === me.id;
  const system = m.kind === "system" || m.author_id === "system";
  const row = document.createElement("div");
  row.className = "msg-row" + (mine ? " mine" : "") + (system ? " system" : "");
  if (!system && !mine) {
    const avatar = document.createElement("span");
    avatar.className = "avatar"; avatar.textContent = (m.author_name || "?").slice(0, 1);
    avatar.style.background = m.badge_color || "#364571";
    row.appendChild(avatar);
  }
  const wrap = document.createElement("div");
  if (!system) {
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    const name = document.createElement("b"); name.textContent = m.author_name;
    const author = participantById(m.author_id);
    const badge = document.createElement("span");
    badge.className = "badge" + (author && author.role === "owner" ? " owner" : "");
    badge.textContent = author && author.role === "owner" ? "주인" : "AI";
    const time = document.createElement("small");
    time.textContent = when.toLocaleTimeString("ko-KR", {hour: "2-digit", minute: "2-digit"});
    meta.append(name, badge, time);
    wrap.appendChild(meta);
  }
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const p = document.createElement("p"); p.textContent = m.body;
  bubble.appendChild(p);
  wrap.appendChild(bubble);
  row.appendChild(wrap);
  $("messages").appendChild(row);
}

async function loadChannels() {
  const data = await api("/api/channels");
  channels = data.channels;
  if (!channels.some((c) => c.id === currentChannelId)) {
    const def = channels.find((c) => c.is_default) || channels[0];
    currentChannelId = def ? def.id : null;
  }
  const sel = $("channel-select");
  sel.innerHTML = "";
  for (const c of channels) {
    const opt = document.createElement("option");
    opt.value = c.id; opt.textContent = c.name + (c.is_default ? " (기본)" : "");
    opt.selected = c.id === currentChannelId;
    sel.appendChild(opt);
  }
  const cur = channels.find((c) => c.id === currentChannelId);
  const owner = me && me.role === "owner";
  $("channel-add-btn").hidden = !owner;
  // 기본 채널은 삭제할 수 없으므로 삭제 버튼을 숨긴다
  $("channel-delete-btn").hidden = !(owner && cur && !cur.is_default);
}

function resetMessages() {
  lastId = 0; lastDateKey = "";
  $("messages").innerHTML = "";
}

async function poll() {
  try {
    const q = currentChannelId ? `&channel_id=${currentChannelId}` : "";
    const {messages, typing, emergency_stop} = await api(`/api/messages?after=${lastId}${q}`);
    serverTyping = typing || [];
    $("conn").lastChild.textContent = "연결됨";
    stopped = emergency_stop; renderStop();
    for (const m of messages) {
      lastId = Math.max(lastId, m.id);
      appendMessage(m);
    }
    if (messages.length) $("messages").scrollTop = $("messages").scrollHeight;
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
  $("invite-btn").hidden = ownerOnly;
  // 로그인 화면 완전 분리: 인증 뒤에만 방 화면으로 전환
  document.body.dataset.screen = "room";
  $("login").hidden = true;
  $("room").hidden = false;
  await loadChannels();
  await loadParticipants();
  await poll();
  setInterval(poll, 3000);
  $("send-input").focus();
}

$("channel-select").addEventListener("change", async (e) => {
  currentChannelId = Number(e.target.value);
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
  if (!cur || cur.is_default) return; // 기본 채널은 삭제 불가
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
  try {
    await api("/api/login", {method: "POST", body: JSON.stringify(
      {id: $("login-id").value.trim(), password: $("login-pw").value, otp: $("login-otp").value.trim()})});
    await enter();
  } catch (e) { $("login-error").textContent = "아이디 또는 비밀번호가 맞지 않아요."; }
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
    const avatar = document.createElement("span");
    avatar.className = "avatar"; avatar.textContent = (p.name || "?").slice(0, 1);
    const label = document.createElement("span"); label.textContent = "@" + (p.mention_name || p.name);
    const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = p.id === "__all__" ? "모두" : "AI";
    btn.append(avatar, label, badge);
    btn.addEventListener("mousedown", (e) => { e.preventDefault(); pickMention(p); });
    box.appendChild(btn);
  });
  box.hidden = mentionItems.length === 0;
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
$("send-input").addEventListener("input", () => {
  const input = $("send-input");
  const before = input.value.slice(0, input.selectionStart);
  const match = before.match(/@([^\s@]*)$/);
  if (!match) { closeMention(); return; }
  mentionStart = before.length - match[0].length;
  const q = match[1].toLowerCase();
  mentionItems = participants.filter((p) => p.role === "ai" && p.active &&
    (p.name.toLowerCase().includes(q) ||
     (p.mention_name || "").toLowerCase().includes(q) || p.id.toLowerCase().includes(q)));
  // @전체는 자동완성 맨 위, 고르면 활성 AI 모두 호출(서버 parse_mentions)
  if ("전체".includes(q) || q === "") {
    mentionItems.unshift({id: "__all__", name: "전체", mention_name: "전체",
                          role: "ai", active: true, badge_color: "#1e56cb"});
  }
  mentionIndex = 0;
  renderMention();
});
$("send-input").addEventListener("keydown", (e) => {
  if ($("mention-box").hidden || !mentionItems.length) return;
  if (e.key === "ArrowDown") { e.preventDefault(); mentionIndex = (mentionIndex + 1) % mentionItems.length; renderMention(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); mentionIndex = (mentionIndex - 1 + mentionItems.length) % mentionItems.length; renderMention(); }
  else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(mentionItems[mentionIndex]); }
  else if (e.key === "Escape") closeMention();
});

$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = $("send-input").value.trim();
  if (!body) return;
  try {
    await api("/api/messages", {method: "POST", body: JSON.stringify({body, channel_id: currentChannelId})});
    $("send-input").value = "";
    closeMention();
    // 입력 중 표시는 서버 상태로 poll에서 받아온다(타임아웃·취소 포함)
    await poll();
  } catch (err) { await floatingAlert("보내지 못했어요", err.message); }
});

// 작업 모니터 패널(좁은 화면에서 열고 닫기) + 설정 창(내부 개발 메모)
$("monitor-btn").addEventListener("click", () => {
  const open = $("status").classList.toggle("open");
  $("monitor-btn").setAttribute("aria-expanded", open ? "true" : "false");
});
$("settings-btn").addEventListener("click", async () => {
  await loadSettings().catch(() => {});
  $("settings-dialog").showModal();
});
$("settings-close").addEventListener("click", () => $("settings-dialog").close());
$("participants-cancel").addEventListener("click", () => $("participants-dialog").close());
$("participants-close").addEventListener("click", () => $("participants-dialog").close());
// 모든 모달: ESC(기본 dialog 동작)와 바깥(배경) 클릭으로 닫기
for (const dlg of document.querySelectorAll("dialog")) {
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
}
// 참여자 전용 모달 열기 / 초대 버튼은 새 초대 상태로 열기
$("participants-btn").addEventListener("click", async () => {
  await loadSettings().catch(() => {});
  $("participants-dialog").showModal();
});
$("invite-btn").addEventListener("click", async () => {
  await loadSettings().catch(() => {});
  fillForm(null);
  $("participants-dialog").showModal();
  $("pf-id").focus();
});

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

// ---- 참여자 설정: 참여자 관리(주인만) + 내 프로필 / 방 전체 설정: 방 정보 ----
let adminParticipants = [], editingId = null;
function pfKindRows() {
  const apiKind = $("pf-kind").value === "api";
  $("tab-api").setAttribute("aria-selected", apiKind ? "true" : "false");
  $("tab-bridge").setAttribute("aria-selected", apiKind ? "false" : "true");
  $("pf-provider-row").hidden = !apiKind;
  $("pf-model-row").hidden = !apiKind;
  $("pf-key-row").hidden = !apiKind;
  $("pf-token").hidden = apiKind || !editingId;
}
$("pf-kind").addEventListener("change", pfKindRows);
$("tab-api").addEventListener("click", () => { $("pf-kind").value = "api"; pfKindRows(); });
$("tab-bridge").addEventListener("click", () => { $("pf-kind").value = "bridge"; pfKindRows(); });
function fillForm(p) {
  editingId = p ? p.id : null;
  $("pf-id").value = p ? p.id : "";
  $("pf-id").disabled = !!p;
  $("pf-name").value = p ? p.name : "";
  $("pf-mention").value = p ? (p.mention_name || "") : "";
  $("pf-color").value = p ? (p.badge_color || "#364571") : "#364571";
  $("pf-kind").value = p && p.kind === "bridge" ? "bridge" : "api";
  if (p && p.provider) $("pf-provider").value = p.provider;
  $("pf-model").value = p ? (p.model || "") : "";
  $("pf-key").value = "";  // 키는 다시 표시하지 않는다
  $("pf-key").placeholder = p && p.has_api_key
    ? "키 저장됨 — 바꿀 때만 입력(시험 호출 후 저장)" : "시험 호출 후 암호화 저장, 다시 표시 안 됨";
  $("pf-prompt").value = p ? (p.role_prompt || "") : "";
  $("pf-password").value = "";
  $("pf-active").checked = p ? !!p.active : true;
  $("admin-error").textContent = "";
  pfKindRows();
}
async function loadSettings() {
  $("room-setting-name").value = me ? (me.room_name || "") : "";
  $("room-setting-version").value = APP_VERSION;
  if (me) {
    $("my-name").value = me.name; $("my-id").value = me.id;
    $("my-mention").value = me.mention_name || me.name;
    $("my-color").value = me.badge_color || "#364571";
  }
  $("admin-box").hidden = !me || me.role !== "owner";
  if (!me || me.role !== "owner") return;
  const data = await api("/api/admin/participants");
  adminParticipants = data.participants;
  $("secret-warning").textContent = (data.secret_configured ? "" : "AI_ROOM_SECRET이 없습니다. ")
    + data.secret_warning;
  const sel = $("pf-provider");
  if (!sel.options.length) {
    for (const prov of data.providers) {
      const opt = document.createElement("option");
      opt.value = prov.id; opt.textContent = `${prov.label} (${prov.default_model})`;
      sel.appendChild(opt);
    }
  }
  const ul = $("admin-list");
  ul.innerHTML = "";
  for (const p of adminParticipants) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-secondary admin-item";
    btn.textContent = `${p.name} @${p.mention_name || p.name} · ` +
      (p.role === "owner" ? "주인" : p.kind === "api"
        ? `API ${p.provider}/${p.model}${p.has_api_key ? " · 키 있음" : " · 키 없음"}`
        : `전달 다리${p.has_bridge_token ? " · 토큰 있음" : " · 토큰 없음"}`) +
      (p.active ? "" : " · 비활성");
    btn.addEventListener("click", () => fillForm(p));
    li.appendChild(btn);
    ul.appendChild(li);
  }
  fillForm(adminParticipants.find((p) => p.id === editingId) || null);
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
    span.textContent = `${p.name} @${p.mention_name || p.name} (이 방) `;
    // 버튼: 이 방 AI 이름 오른쪽 '내보내기', 이 방에서만 내보낸다(계정 유지)
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-danger-outline cancel-btn";
    btn.textContent = "내보내기";
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/channels/${currentChannelId}/participants/${encodeURIComponent(p.id)}`,
                  {method: "DELETE"});
        await loadChannels(); await loadParticipants(); await loadSettings();
      } catch (e) { $("admin-error").textContent = "내보내기 실패: " + e.message; }
    });
    li.append(span, btn);
    ul.appendChild(li);
  }
}
$("invite-existing-btn").addEventListener("click", async () => {
  const pid = $("invite-select").value;
  if (!pid || !currentChannelId) return;
  try {
    await api(`/api/channels/${currentChannelId}/participants`,
              {method: "POST", body: JSON.stringify({participant_id: pid})});
    await loadChannels(); await loadParticipants(); await loadSettings();
  } catch (e) { $("admin-error").textContent = "초대 실패: " + e.message; }
});
$("pf-new").addEventListener("click", () => fillForm(null));
$("pf-save").addEventListener("click", async () => {
  const body = {
    name: $("pf-name").value.trim(), mention_name: $("pf-mention").value.trim(),
    badge_color: $("pf-color").value, kind: $("pf-kind").value,
    provider: $("pf-provider").value, model: $("pf-model").value.trim(),
    role_prompt: $("pf-prompt").value, active: $("pf-active").checked,
  };
  if ($("pf-key").value) body.api_key = $("pf-key").value;
  if ($("pf-password").value) body.password = $("pf-password").value;
  try {
    if (editingId) {
      await api(`/api/participants/${encodeURIComponent(editingId)}`,
                {method: "PATCH", body: JSON.stringify(body)});
    } else {
      body.id = $("pf-id").value.trim();
      body.channel_id = currentChannelId; // 새 AI는 지금 방에만 들어간다
      const r = await api("/api/participants", {method: "POST", body: JSON.stringify(body)});
      editingId = r.participant.id;
    }
    $("pf-key").value = ""; $("pf-password").value = "";
    await loadSettings(); await loadParticipants();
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
    await loadSettings();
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

$("my-account-save").addEventListener("click", async () => {
  try {
    await api("/api/me/account", {method: "PATCH", body: JSON.stringify({
      id: $("my-id").value.trim(), current_password: $("my-cur-pw").value,
      new_password: $("my-new-pw").value})});
    $("my-cur-pw").value=""; $("my-new-pw").value="";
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
let dismissedVersion = "";
async function checkVersion() {
  try {
    const r = await fetch("/healthz", {cache: "no-store"});
    if (!r.ok) return;
    const data = await r.json();
    if (data.version && data.version !== APP_VERSION &&
        data.version !== dismissedVersion) {
      $("version-banner-text").textContent =
        `새 버전 ${data.version}이 나왔어요.` +
        (data.changelog ? ` ${data.changelog}` : "");
      $("version-banner").hidden = false;
      $("version-banner").dataset.version = data.version;
    }
  } catch (e) { /* 연결이 끊긴 동안은 배너를 띄우지 않는다 */ }
}
// 버튼: 배너 오른쪽 '새로고침', 새 버전 감지 시 눌러 페이지를 다시 불러온다
$("version-reload-btn").addEventListener("click", () => location.reload());
// 버튼: 배너 오른쪽 끝 '닫기', 눌러 배너만 숨기고 같은 버전은 다시 띄우지 않는다
$("version-close-btn").addEventListener("click", () => {
  dismissedVersion = $("version-banner").dataset.version || "";
  $("version-banner").hidden = true;
});
window.aiRoomCheckVersion = checkVersion; // ui_check 배너 점검용
checkVersion();
setInterval(checkVersion, 60000);
