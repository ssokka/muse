"use strict";
const $ = (id) => document.getElementById(id);
let me = null, lastId = 0, stopped = false;
let participants = [], lastDateKey = "";
const typing = new Map(); // participant_id -> {name, until}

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

function renderStop() {
  const label = stopped ? "재개" : "비상 정지";
  $("stop-btn").textContent = label;
  $("stop-btn-panel").textContent = label;
  $("stop-state").textContent = stopped ? "비상 정지 중" : "정상";
}

function renderTyping() {
  const now = Date.now();
  for (const [id, t] of typing) if (t.until < now) typing.delete(id);
  const names = [...typing.values()].map((t) => t.name);
  const box = $("typing");
  box.hidden = names.length === 0;
  box.innerHTML = "";
  if (names.length) {
    const span = document.createElement("span");
    span.className = "dots";
    span.textContent = names.join(", ") + " 입력 중";
    box.appendChild(span);
  }
  const list = $("work-list");
  list.innerHTML = "";
  for (const name of names) {
    const li = document.createElement("li");
    li.textContent = name + " — 답글 작성 중";
    list.appendChild(li);
  }
  $("work-empty").hidden = names.length > 0;
}

function participantById(id) { return participants.find((p) => p.id === id); }

async function loadParticipants() {
  // 참여자 목록은 서버 설정에서 불러온다(이름 하드코딩 금지 M01)
  const data = await api("/api/participants");
  participants = data.participants;
  const ul = $("participants");
  ul.innerHTML = "";
  for (const p of participants) {
    const li = document.createElement("li");
    const avatar = document.createElement("span");
    avatar.className = "avatar"; avatar.textContent = (p.name || "?").slice(0, 1);
    const name = document.createElement("span");
    name.textContent = p.name + (me && p.id === me.id ? " (나)" : "");
    const badge = document.createElement("span");
    badge.className = "badge" + (p.role === "owner" ? " owner" : "");
    badge.textContent = p.role === "owner" ? "주인" : "AI";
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
  if (typing.delete(m.author_id)) renderTyping();
}

async function poll() {
  try {
    const {messages, emergency_stop} = await api(`/api/messages?after=${lastId}`);
    $("conn").lastChild.textContent = "연결됨";
    stopped = emergency_stop; renderStop();
    for (const m of messages) {
      lastId = Math.max(lastId, m.id);
      appendMessage(m);
    }
    if (messages.length) $("messages").scrollTop = $("messages").scrollHeight;
    renderTyping();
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
  // 로그인 화면 완전 분리: 인증 뒤에만 방 화면으로 전환
  document.body.dataset.screen = "room";
  $("login").hidden = true;
  $("room").hidden = false;
  await loadParticipants();
  await poll();
  setInterval(poll, 3000);
  $("send-input").focus();
}

$("login-btn").addEventListener("click", async () => {
  try {
    await api("/api/login", {method: "POST", body: JSON.stringify(
      {id: $("login-id").value.trim(), password: $("login-pw").value})});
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
    btn.type = "button"; btn.className = "mention-item"; btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", i === mentionIndex ? "true" : "false");
    const avatar = document.createElement("span");
    avatar.className = "avatar"; avatar.textContent = (p.name || "?").slice(0, 1);
    const label = document.createElement("span"); label.textContent = "@" + p.name;
    const badge = document.createElement("span"); badge.className = "badge"; badge.textContent = "AI";
    btn.append(avatar, label, badge);
    btn.addEventListener("mousedown", (e) => { e.preventDefault(); pickMention(p); });
    box.appendChild(btn);
  });
  box.hidden = mentionItems.length === 0;
}
function pickMention(p) {
  const input = $("send-input");
  const cursor = input.selectionStart;
  input.value = input.value.slice(0, mentionStart) + "@" + p.name + " " + input.value.slice(cursor);
  const pos = mentionStart + p.name.length + 2;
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
  mentionItems = participants.filter((p) => p.role === "ai" &&
    (p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)));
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
    const data = await api("/api/messages", {method: "POST", body: JSON.stringify({body})});
    $("send-input").value = "";
    closeMention();
    // 호출된 AI는 입력 중 표시 + 작업 모니터에 올린다(답이 오면 poll에서 내린다)
    for (const route of data.routes || []) {
      if (route.status === "calling" || route.status === "queued") {
        const p = participantById(route.participant_id);
        typing.set(route.participant_id,
          {name: p ? p.name : route.participant_id, until: Date.now() + 180000});
      }
    }
    renderTyping();
    await poll();
  } catch (err) { alert("보내지 못했어요: " + err.message); }
});

// 작업 모니터 패널(좁은 화면에서 열고 닫기) + 설정 창(내부 개발 메모)
$("monitor-btn").addEventListener("click", () => {
  const open = $("status").classList.toggle("open");
  $("monitor-btn").setAttribute("aria-expanded", open ? "true" : "false");
});
$("settings-btn").addEventListener("click", () => $("settings-dialog").showModal());
$("settings-close").addEventListener("click", () => $("settings-dialog").close());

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

enter().catch(() => { /* 로그인 화면 유지 */ });
