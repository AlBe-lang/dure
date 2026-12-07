// 두레 확장 옆 패널 화면. 두레에 직접 붙지 않고, 확장 본체와 postMessage로만 주고받는다.
(function () {
  "use strict";
  const vs = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : { postMessage: (m) => window.__sent && window.__sent.push(m), getState: () => null, setState: () => {} };
  const app = document.getElementById("app");
  const I = window.DureExtI18n;   // media/i18n.js (VS Code 표시 언어)
  const t = I ? I.make(I.pick(document.documentElement.lang)) : (k) => k;
  let S = { connected: false, sessions: {}, groups: [], agents: [] };
  let open = (vs.getState() || {}).open || null;   // 보고 있는 대화
  const drafts = {};
  const decided = {};   // 이 화면에서 답한 권한 (서버의 permission-done이 오기 전)

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const agent = (id) => S.agents.find((a) => a.id === id) || { id, name: id || t("에이전트"), color: "#888" };
  const STATUS = { working: ["work", t("일하는 중")], waiting: ["wait", t("확인 필요")], done: ["done", t("끝남")], error: ["err", t("문제")], idle: ["", t("기다리는 중")] };
  function statusOf(s) {
    const e = [...s.log].reverse().find((x) => x.type === "status");
    return e ? e.status : "idle";
  }
  const stTag = (st) => { const [c, label] = STATUS[st] || STATUS.idle; return `<span class="st ${c}">${label}</span>`; };
  function titleOf(s) {
    if (s.title) return s.title;
    const you = s.log.find((e) => e.type === "you");
    return you ? you.text.replace(/\s+/g, " ").slice(0, 20) : agent(s.agent).name;
  }
  const groupOf = (id) => S.groups.find((g) => (g.members || []).includes(id));
  const roleOf = (g, id) => (!g || (g.members || []).length < 2 ? "" : g.way === "split" ? (g.maker === id ? "Maker" : "Reviewer") : "");

  /* ---------- 에이전트 글: dure-flow는 단계 상자로, 코드는 그대로, 굵은 글씨 ---------- */
  function md(text) {
    const out = [];
    const re = /```([\w-]*)\n([\s\S]*?)```/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      out.push(inline(text.slice(last, m.index)));
      if (m[1] === "dure-flow") {
        try {
          const j = JSON.parse(m[2]);
          const W = { done: t("끝남"), doing: t("하는 중"), todo: t("남음") };
          out.push(`<div class="box"><h4>${t("작업 진행 상황")}</h4><ol class="steps">${(j.steps || []).map((s) => `<li class="${s.s === "doing" ? "doing" : ""}">${esc(s.t)}<span>${W[s.s] || ""}</span></li>`).join("")}</ol></div>`);
        } catch { out.push(`<pre>${esc(m[2])}</pre>`); }
      } else if (m[1].startsWith("dure-")) { /* 막대그림·검토 결과: 두레 앱에서 봐요 */ }
      else out.push(`<pre>${esc(m[2])}</pre>`);
      last = re.lastIndex;
    }
    const rest = text.slice(last).replace(/```[\w-]*\n[\s\S]*$/, "");   // 아직 닫히지 않은 블록은 숨긴다 (쓰는 중)
    out.push(inline(rest));
    return out.join("");
  }
  const inline = (t) => t.trim() ? `<p>${esc(t.trim()).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\n/g, "<br>")}</p>` : "";

  /* ---------- 대화 기록 → 화면 조각 ---------- */
  function turns(s) {
    const done = new Map();
    for (const e of s.log) if (e.type === "permission-done") done.set(e.id, e);
    const items = []; let cur = null;
    const agentTurn = () => { if (!cur) { cur = { k: "agent", text: "", files: [] }; items.push(cur); } return cur; };
    for (const e of s.log) {
      if (e.type === "you") { items.push({ k: "me", text: e.text }); cur = null; }
      else if (e.type === "message-start") { cur = null; agentTurn(); }
      else if (e.type === "text") agentTurn().text += e.delta;
      else if (e.type === "tool" && e.file && /^(Write|Edit|MultiEdit)$/.test(e.name)) { const t = agentTurn(); const n = e.file.split(/[\\/]/).pop(); if (!t.files.includes(n)) t.files.push(n); }
      else if (e.type === "permission") { items.push({ k: "perm", e, done: done.get(e.id) || decided[e.id] }); cur = null; }
      else if (e.type === "note" || e.type === "auto-allowed" || e.type === "handoff") items.push({ k: "note", text: e.text || e.title });
      else if (e.type === "status" && e.status === "error" && e.message) items.push({ k: "err", text: e.message });
    }
    return items;
  }
  function renderItem(it) {
    if (it.k === "me") return `<div class="me">${esc(it.text)}</div>`;
    if (it.k === "note") return `<p class="note">${esc(it.text)}</p>`;
    if (it.k === "err") return `<p class="note err">${esc(it.text)}</p>`;
    if (it.k === "agent") return `<div class="agent">${md(it.text)}${it.files.length ? `<div class="box"><h4>${t("바뀐 파일 {n}개", { n: it.files.length })}</h4><ul class="files">${it.files.map((f) => `<li><button type="button" data-file="${esc(f)}">${esc(f)}</button></li>`).join("")}</ul></div>` : ""}</div>`;
    const e = it.e;
    if (it.done) return `<p class="note">${esc(e.title || e.tool)}: ${it.done.expired ? t("답할 수 없게 됐어요") : it.done.allow ? t("허용했어요") : t("거부했어요")}</p>`;
    const danger = e.level === "danger";
    return `<div class="perm${danger ? " danger" : ""}"><b>${esc(e.title || e.tool)}</b>${e.plain ? `<p>${esc(e.plain)}</p>` : ""}${e.cmd ? `<code class="cmd">${esc(e.cmd)}</code>` : ""}
      <div class="btns"><button type="button" class="btn${danger ? " danger" : ""}" data-perm="${esc(e.id)}" data-allow="1">${danger ? t("그래도 허용") : t("허용")}</button><button type="button" class="btn sec" data-perm="${esc(e.id)}">${t("거부")}</button>${e.canAlways && !danger ? `<button type="button" class="btn link" data-perm="${esc(e.id)}" data-allow="1" data-always="1">${t("항상 허용")}</button>` : ""}</div></div>`;
  }

  /* ---------- 화면 ---------- */
  function row(s, sub) {
    const g = groupOf(s.paneId), role = roleOf(g, s.paneId);
    const name = sub ? `${esc(agent(s.agent).name)}${role ? ` <span class="who">${role}</span>` : ""}` : `${esc(titleOf(s))} <span class="who">${esc(agent(s.agent).name)}</span>`;
    return `<button type="button" class="row${sub ? " sub" : ""}" data-open="${esc(s.paneId)}">${sub ? "" : `<span class="sw" data-color="${esc(agent(s.agent).color)}"></span>`}<span class="nm">${name}</span>${stTag(statusOf(s))}</button>`;
  }
  function list() {
    const ss = Object.values(S.sessions);
    const inGroup = new Set();
    const projs = S.groups.filter((g) => (g.members || []).some((id) => S.sessions[id]));
    let h = "";
    if (projs.length) {
      h += `<div class="sec">${t("프로젝트")}</div>`;
      for (const g of projs) {
        const ms = g.members.map((id) => S.sessions[id]).filter(Boolean);
        ms.forEach((s) => inGroup.add(s.paneId));
        const worst = ms.map(statusOf).find((x) => x === "waiting") || ms.map(statusOf).find((x) => x === "working") || ms.map(statusOf)[0];
        h += `<div class="row head"><span class="sw" data-color="${esc(g.color || "#888")}"></span><span class="nm">${esc(g.name || t("프로젝트"))}</span>${stTag(worst)}</div>` + ms.map((s) => row(s, true)).join("");
      }
    }
    const solo = ss.filter((s) => !inGroup.has(s.paneId));
    if (solo.length) h += `<div class="sec">${t("대화")}</div>` + solo.map((s) => row(s, false)).join("");
    if (!ss.length) h += `<div class="empty"><button type="button" class="btn" data-act="new">${t("새 대화")}</button></div>`;
    return `<div class="view">${h}</div>`;
  }
  function talk(s) {
    const g = groupOf(s.paneId), role = roleOf(g, s.paneId);
    const sub = [g ? g.name : s.folder, role].filter(Boolean).join(" · ");
    return `<div class="talk-head"><button type="button" class="ib" data-act="back" title="${t("목록")}" aria-label="${t("목록")}"><svg viewBox="0 0 16 16"><path d="M10 3L5 8l5 5"/></svg></button>
      <div class="t"><b>${esc(titleOf(s))}</b><small>${esc(agent(s.agent).name)}${sub ? " · " + esc(sub) : ""}</small></div>${stTag(statusOf(s))}</div>
      <div class="view msgs" id="msgs">${turns(s).map(renderItem).join("")}</div>
      <form class="compose" id="compose"><textarea id="ask" rows="2" aria-label="${esc(t("{name}에게 부탁하기", { name: agent(s.agent).name }))}" placeholder="${esc(t("{name}에게 부탁하기", { name: agent(s.agent).name }))}">${esc(drafts[s.paneId] || "")}</textarea><button type="submit" class="btn">${t("보내기")}</button></form>`;
  }
  const paint = () => app.querySelectorAll("[data-color]").forEach((el) => { if (/^#[0-9a-f]{3,8}$/i.test(el.dataset.color)) el.style.background = el.dataset.color; });
  function render() {
    draw(); paint();
  }
  function draw() {
    if (!S.connected) { app.innerHTML = `<div class="off"><p>${t("두레가 꺼져 있어요.")}</p><button type="button" class="btn" data-act="start">${t("두레 켜기")}</button></div>`; return; }
    const s = open && S.sessions[open];
    if (!s) { open = null; vs.setState({ open }); app.innerHTML = list(); return; }
    const box = document.getElementById("msgs");
    const atBottom = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const focused = document.activeElement && document.activeElement.id === "ask";
    app.innerHTML = talk(s);
    const nb = document.getElementById("msgs");
    if (atBottom) nb.scrollTop = nb.scrollHeight;
    if (focused) { const a = document.getElementById("ask"); a.focus(); a.selectionStart = a.selectionEnd = a.value.length; }
  }
  let pending = 0;
  const soon = () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; render(); }); };

  window.addEventListener("message", (ev) => {
    const m = ev.data || {};
    if (m.type === "state") { S = m.state; if (m.open) { open = m.open; vs.setState({ open }); } soon(); }
    else if (m.type === "groups") { S.groups = m.groups; soon(); }
    else if (m.type === "opened") { const s = S.sessions[m.paneId] || (S.sessions[m.paneId] = { paneId: m.paneId, agent: "", folder: m.folder, title: "", log: [] }); s.folder = m.folder; s.title = m.title || s.title; soon(); }
    else if (m.type === "event") { const s = S.sessions[m.paneId]; if (s) { s.log.push(m.e); soon(); } }
    else if (m.type === "error" && m.paneId && S.sessions[m.paneId]) { S.sessions[m.paneId].log.push({ type: "status", status: "error", message: m.message }); soon(); }
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.open) { open = b.dataset.open; vs.setState({ open }); render(); const nb = document.getElementById("msgs"); if (nb) nb.scrollTop = nb.scrollHeight; return; }
    if (b.dataset.act === "back") { open = null; vs.setState({ open }); render(); return; }
    if (b.dataset.act === "start") return vs.postMessage({ type: "start" });
    if (b.dataset.act === "new") return vs.postMessage({ type: "new" });
    if (b.dataset.file) return vs.postMessage({ type: "file", paneId: open, file: b.dataset.file });
    if (b.dataset.perm) {
      const allow = !!b.dataset.allow;
      decided[b.dataset.perm] = { allow };
      vs.postMessage({ type: "permission", paneId: open, id: b.dataset.perm, allow, always: !!b.dataset.always });
      render();
    }
  });
  document.addEventListener("input", (e) => { if (e.target.id === "ask") drafts[open] = e.target.value; });
  document.addEventListener("keydown", (e) => { if (e.target.id === "ask" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); document.getElementById("compose").requestSubmit(); } });
  document.addEventListener("submit", (e) => {
    e.preventDefault();
    const a = document.getElementById("ask"); const text = a.value.trim();
    if (!text || !open) return;
    vs.postMessage({ type: "send", paneId: open, text });
    drafts[open] = ""; a.value = "";
  });
  render();
  vs.postMessage({ type: "ready" });
})();
