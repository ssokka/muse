"use strict";
const $ = (id) => document.getElementById(id);
let me = null, lastId = 0, stopped = false;

// PWA 설치 안내는 첫 접속 때만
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
  $("stop-btn").textContent = stopped ? "재개" : "비상 정지";
  $("stop-state").textContent = stopped ? "비상 정지 중" : "정상";
}

async function loadParticipants() {
  // 참여자 목록은 서버 설정에서 불러온다(이름 하드코딩 금지 M01)
  const {participants} = await api("/api/participants");
  $("participants").innerHTML = participants.map(
    (p) => `<li>${p.name} <small>${p.role === "owner" ? "주인" : "AI"}</small></li>`).join("");
}

async function poll() {
  try {
    const {messages, emergency_stop} = await api(`/api/messages?after=${lastId}`);
    $("conn").textContent = "연결됨";
    stopped = emergency_stop; renderStop();
    for (const m of messages) {
      lastId = Math.max(lastId, m.id);
      const div = document.createElement("div");
      div.className = "msg";
      const time = new Date(m.ts * 1000).toLocaleTimeString("ko-KR", {hour: "2-digit", minute: "2-digit"});
      div.innerHTML = `<b></b> <small>${time}</small><p></p>`;
      div.querySelector("b").textContent = m.author_name;
      div.querySelector("p").textContent = m.body;
      $("messages").appendChild(div);
    }
    if (messages.length) $("messages").scrollTop = $("messages").scrollHeight;
  } catch (e) {
    $("conn").textContent = "연결 끊김";
    if (e.status === 401) location.reload();
  }
}

async function enter() {
  me = await api("/api/me");
  $("room-name").textContent = me.room_name;
  document.title = me.room_name;
  stopped = me.emergency_stop; renderStop();
  $("stop-btn").hidden = me.role !== "owner";
  $("login").hidden = true;
  $("room").hidden = false;
  await loadParticipants();
  await poll();
  setInterval(poll, 3000);
}

$("login-btn").addEventListener("click", async () => {
  try {
    await api("/api/login", {method: "POST", body: JSON.stringify(
      {id: $("login-id").value.trim(), password: $("login-pw").value})});
    await enter();
  } catch (e) { $("login-error").textContent = "아이디 또는 비밀번호가 맞지 않아요."; }
});
$("login-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") $("login-btn").click(); });

$("send-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = $("send-input").value.trim();
  if (!body) return;
  try {
    await api("/api/messages", {method: "POST", body: JSON.stringify({body})});
    $("send-input").value = "";
    await poll();
  } catch (err) { alert("보내지 못했어요: " + err.message); }
});

// 비상 정지: 상단 오른쪽 '비상 정지' → 확인 창 '정지 실행' 눌러야 중단, 재개는 같은 자리 '재개'
$("stop-btn").addEventListener("click", async () => {
  if (stopped) {
    const r = await api("/api/emergency-stop", {method: "POST", body: JSON.stringify({stop: false})});
    stopped = r.emergency_stop; renderStop();
  } else {
    $("stop-dialog").showModal();
  }
});
$("stop-cancel").addEventListener("click", () => $("stop-dialog").close());
$("stop-confirm").addEventListener("click", async () => {
  const r = await api("/api/emergency-stop", {method: "POST", body: JSON.stringify({stop: true})});
  stopped = r.emergency_stop; renderStop();
  $("stop-dialog").close();
});

enter().catch(() => { /* 로그인 화면 유지 */ });
