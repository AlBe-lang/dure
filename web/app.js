(() => {
  "use strict";
  const M = window.MOCK;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const MOD = isMac ? "⌘" : "Ctrl";
  if (!isMac) $$("kbd.mod, kbd .mod").forEach((k) => (k.textContent = "Ctrl"));

  /* ---------- 설정 ---------- */
  const DEFAULTS = {
    theme: "system", font: "system", size: 14, leading: 1.55, density: "cozy", cAccent: "#1f1c2e",
    visual: "diagram", when: "auto", reduceMotion: false, agentColors: {}, agentAuth: {}, agentPerm: {}, customAgents: [],
    tourDone: false,   // 처음 켰을 때 사용 안내를 봤는지
    setupDone: false,  // 처음 켰을 때 시작 도우미(AI 준비)를 봤는지
    notifyDone: true, notifyWait: true, notifySound: false, notifyWhen: "away", notifyContent: "fact", notifySummary: false, notifyReport: false, notifyReply: false, channels: {},
    layout: { groups: [], pg: {} },
    rules: M.rules,   // 모든 에이전트에게 하는 말 (새로 여는 창부터)   // 묶음 구성 (어떤 창이 어떤 묶음인지). 서버로 켰을 때만 씀
    lang: "",   // 화면 언어. 비워 두면 컴퓨터 설정 따르기
    editor: "",   // 열 편집기 (vscode · cursor). 비워 두면 찾은 것 중 첫째
    model: ""   // 비워 두면 각 에이전트의 기본 모델 (시험할 때만 haiku 등을 넣음)
  };
  /* 글꼴은 바깥에서 받지 않는다 (접속 기록이 남지 않게). 이 컴퓨터에 있는 글꼴만 쓴다 */
  const SYS_FONT = "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Malgun Gothic', 'Segoe UI', system-ui, sans-serif";
  const FONTS = {
    system: SYS_FONT,
    pretendard: `'Pretendard Variable', Pretendard, ${SYS_FONT}`,
    noto: `'Noto Sans KR', 'Noto Sans CJK KR', ${SYS_FONT}`,
    myeongjo: `'Nanum Myeongjo', AppleMyungjo, 'Batang', serif`
  };
  /* 권한 방식: 고정하지 않고 에이전트마다 고른다 */
  const PERM_MODES = [
    { id: "ask",     name: "Default",                 note: "파일을 고치거나 명령을 실행할 때마다 물어봐요. 처음엔 이걸 권해요" },
    { id: "edits",   name: "Accept edits",            note: "작업 폴더 안 파일은 묻지 않고 고치고, 명령 실행은 물어봐요" },
    { id: "auto",    name: "Auto",                    note: "에이전트가 위험하지 않다고 본 일은 묻지 않아요. 묻지 않은 일은 이 화면이 막을 수 없어요" },
    { id: "plan",    name: "Plan",                    note: "읽기만 하고 아무것도 바꾸지 않아요. 무엇을 할지 먼저 보고 싶을 때" },
    { id: "machine", name: "CLI settings",            note: "터미널에서 쓰던 그 에이전트의 설정을 그대로 써요. 자동 허용 규칙도 함께 따라와요" }
  ];
  const KEY = "dure.settings.v4";
  let S = structuredClone(DEFAULTS);
  try { Object.assign(S, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch (_) {}
  /* 설정은 이 브라우저(빠르게)와 서버(~/.dure/settings.json, 오래 보관) 둘 다에 둔다 */
  let saveTimer = null;
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (_) {}
    if (location.protocol !== "http:" && location.protocol !== "https:") return;
    if (REMOTE) return;   // 휴대폰에서는 서버 설정을 바꾸지 않는다 (이 휴대폰에만 남김)
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const { model, ...settings } = S;   // 시험용 모델 설정은 서버에 남기지 않는다
      fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings }) }).catch(() => {});
    }, 400);
  };
  const perm = (id) => S.agentPerm[id] || "ask";
  const auth = (id) => S.agentAuth[id] || "sub";

  /* 서버와 이야기하기. 파일을 더블클릭해 열었을 때(file://)는 서버가 없으니 가짜 데이터로 */
  const API = location.protocol === "http:" || location.protocol === "https:";
  /* 휴대폰 입구로 들어옴: 보기 · 권한 허용/거부 · 부탁만. 나머지 단추는 숨기고 서버도 막는다 */
  const REMOTE = API && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
  if (REMOTE) document.documentElement.classList.add("remote");
  /* 서버 설정을 받은 뒤에 묶음 구성을 되살린다 */
  let settingsReadyDone; const settingsReady = new Promise((ok) => (settingsReadyDone = ok));
  async function api(method, path, body) {
    const r = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch (_) {}
    if (!r.ok) throw new Error(j?.error || t("요청이 실패했어요 ({status})", { status: r.status }));
    return j;
  }
  let serverAgents = null;   // 서버가 찾은 에이전트 (설치 여부·버전 포함)
  async function loadAgents(refresh) {
    if (!API) return;
    try { serverAgents = (await api("GET", "/api/agents" + (refresh ? "?refresh=1" : ""))).agents; }
    catch (e) { toast(t("에이전트 목록을 불러오지 못했어요. {msg}", { msg: e.message })); }
  }

  /* 편집기로 열기: 서버가 찾은 VS Code · Cursor */
  let editors = API ? [] : (M.editors || []);
  async function loadEditors() {
    if (!API || REMOTE) return;
    try { editors = (await api("GET", "/api/editors")).editors || []; } catch (_) { editors = []; }
  }
  const editor = () => editors.find((e) => e.id === S.editor) || editors[0] || null;
  const openWith = () => t("{name}로 열기", { name: editor()?.name || "" });
  async function openInEditor(folder, file) {
    const ed = editor(); if (!ed || !folder) return;
    if (!API) return toast(file ? t("{name}에서 {file}을 열었어요.", { name: ed.name, file }) : t("{name}에서 폴더를 열었어요.", { name: ed.name }));
    try { await api("POST", "/api/editors/open", { editor: ed.id, folder, ...(file ? { file } : {}) }); }
    catch (e) { toast(e.message); }
  }

  /* 에이전트 목록 = 찾은 것 + 직접 추가한 것 */
  const agents = () => serverAgents || [...M.agents, ...S.customAgents];
  const agent = (id) => agents().find((a) => a.id === id) || { id, name: id, color: "#667085", link: "?" };
  const color = (id) => S.agentColors[id] || agent(id).color;
  /* 지금 대화할 수 있는 에이전트: 서버가 알려 준다 (전용 연결·ACP). 나머지는 고를 수 없게 한 줄로만 알린다 */
  const canTalk = (a) => a.installed !== false && (!API || !!a.talk) && !(a.apiOnly && auth(a.id) !== "api");

  const isDark = () => S.theme === "dark" || (S.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  function applySettings() {
    const root = document.documentElement;
    if (S.theme === "system") delete root.dataset.theme; else root.dataset.theme = S.theme;
    root.dataset.density = S.density;
    root.dataset.motion = S.reduceMotion ? "reduce" : "full";
    root.style.setProperty("--font", FONTS[S.font] || FONTS.system);
    root.style.setProperty("--fs", S.size + "px");
    root.style.setProperty("--lh", S.leading);
    // 버튼 색: 기본값이면 테마의 주 버튼 색(어두운 테마에서도 보이게), 바꿨으면 그 색
    if (S.cAccent && S.cAccent !== DEFAULTS.cAccent) { root.style.setProperty("--accent-btn", S.cAccent); root.style.setProperty("--accent-ink", "#fff"); } else { root.style.removeProperty("--accent-btn"); root.style.removeProperty("--accent-ink"); }
    DureI18n.setLang(S.lang || DureI18n.guess());   // 비어 있으면 컴퓨터 언어
    labelBell();
  }

  /* ---------- 상태 ---------- */
  // view: "home" | "pane:<id>" | "<프로젝트 id>"
  const state = {
    panes: API ? [] : structuredClone(M.panes), groups: API ? [] : structuredClone(M.groups),
    view: "home", maxId: null, selected: new Set(), nextId: 10, query: ""
  };
  const STATUS = { idle: "기다리는 중", working: "일하는 중", waiting: "내 확인이 필요해요", done: "끝났어요", error: "문제가 생겼어요" };
  const STATUS_SHORT = { idle: "대기", working: "일하는 중", waiting: "확인 필요", done: "끝남", error: "문제 생김" };
  /* 서버가 다시 켜진 뒤 아직 말을 안 보낸 창 = 쉬는 중 (말을 보내면 지난 대화에 이어서 다시 실행) */
  const stShort = (p) => t(p.resting && p.status !== "error" ? "쉬는 중" : STATUS_SHORT[p.status]);
  const stLong = (p) => t(p.resting && p.status !== "error" ? "쉬는 중이에요. 말을 보내면 지난 대화에 이어서 해요" : STATUS[p.status]);
  const WAY = { split: "Maker, Reviewer", together: "Together" };
  /* 프로젝트 색 7가지 (보라·테라코타는 뺌). 새 프로젝트는 아직 안 쓴 색부터 */
  const PROJECT_COLORS = ["#c26877", "#8a6be8", "#e0874a", "#d9658f", "#6f78b8", "#4f948c", "#a8836a"];   // 노을: 장미·연보라·복숭아·분홍·주변 그늘·저녁 물빛·모래
  const nextColor = () => { const used = state.groups.map((g) => g.color); return PROJECT_COLORS.find((c) => !used.includes(c)) || PROJECT_COLORS[state.groups.length % PROJECT_COLORS.length]; };
  const pcolor = (g) => (g && /^#[0-9a-f]{6}$/i.test(g.color || "") ? g.color : PROJECT_COLORS[0]);

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function md(src) {
    // [이름](주소) 링크는 이름만 보인다 (file:// 같은 주소는 눌러도 열리지 않으니 글자로만)
    const inline = (t) => esc(t.replace(/\[([^\]\n]+)\]\((?:file|https?):\/\/[^)\s]+\)/g, "`$1`")).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`(.+?)`/g, "<code>$1</code>");
    let out = "", list = false;
    for (const l of src.split("\n")) {
      if (/^- /.test(l)) { if (!list) { out += "<ul>"; list = true; } out += `<li>${inline(l.slice(2))}</li>`; continue; }
      if (list) { out += "</ul>"; list = false; }
      if (l.trim()) out += `<p>${inline(l)}</p>`;
    }
    return out + (list ? "</ul>" : "");
  }
  const plain = (src) => src.replace(/\[([^\]\n]+)\]\((?:file|https?):\/\/[^)\s]+\)/g, "$1").replace(/\*\*(.+?)\*\*/g, "$1").replace(/`(.+?)`/g, "$1");
  const base = (p) => p.split("/").pop();
  /* 받침에 따라 조사 고르기: josa("텔레그램", "을", "를") → "텔레그램을". "으로"는 ㄹ 받침이면 "로" */
  function josa(word, withFinal, without) {
    const c = word.charCodeAt(word.length - 1) - 0xac00;
    if (c < 0 || c > 11171) return word + without;
    const fin = c % 28;
    if (withFinal === "으로" && fin === 8) return word + "로";
    return word + (fin ? withFinal : without);
  }
  const nowHM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const findPane = (id) => state.panes.find((p) => p.id === id);
  const findGroup = (id) => state.groups.find((g) => g.id === id);
  const members = (g) => state.panes.filter((p) => p.group === g.id);
  const soloPanes = () => state.panes.filter((p) => !p.group);
  const pendingList = () => {
    const out = [];
    state.panes.forEach((p) => p.messages.forEach((m) => (m.blocks || []).forEach((b) => { if (b.type === "permission" && !b.decided) out.push({ p, b }); })));
    return out;
  };
  /* 대화 이름: 적은 이름 → 첫 부탁 앞 20자 → 폴더 이름 */
  function titleOf(p) {
    if (p.title) return p.title;
    const first = p.messages.find((m) => m.who === "me" && m.text);
    if (first) { const t = first.text.replace(/\s+/g, " ").trim(); return t.length > 20 ? t.slice(0, 20) + "…" : t; }
    return base(p.folder);
  }
  /* 역할은 대화가 둘 이상인 프로젝트에서만 */
  function roleOf(p) {
    const g = p.group && findGroup(p.group);
    if (!g || members(g).length < 2) return "";
    if (g.way === "together") return "Together";
    return g.maker === p.id ? "Maker" : p.live ? "Reviewer · read-only" : "Reviewer";
  }
  /* 역할 표시: Maker, Reviewer 방식에서는 눌러서 Maker를 바꾼다 */
  function roleChip(p) {
    const g = p.group && findGroup(p.group);
    const r = roleOf(p);
    if (!r) return "";
    if (g.way !== "split") return `<span class="role-chip static">${r}</span>`;
    const isMaker = g.maker === p.id;
    const tip = isMaker ? (members(g).length === 2 ? t("누르면 다른 대화와 역할을 바꿔요") : t("Maker로 바꿀 대화의 Reviewer 표시를 눌러 주세요")) : t("누르면 이 대화가 Maker가 돼요");
    return `<button type="button" class="role-chip${isMaker ? " maker" : ""}" data-act="role" title="${tip}" aria-label="${t("역할: {role}. {tip}", { role: roleOf(p), tip })}">${roleOf(p)}</button>`;
  }
  function swapRole(p) {
    const g = findGroup(p.group); if (!g || g.way !== "split") return;
    let next = p.id;
    if (g.maker === p.id) {
      const others = members(g).filter((q) => q.id !== p.id);
      if (others.length !== 1) return toast(t("Maker로 바꿀 대화의 Reviewer 표시를 눌러 주세요."));
      next = others[0].id;
    }
    g.maker = next; render();
    toast(t("이제 {name}가 Maker예요. 나머지는 Reviewer로 검토만 해요.", { name: agent(findPane(next).agent).name }));
  }
  /* 진행률: 마지막 흐름 블록의 끝난 단계 수. 흐름이 없으면 상태로 */
  function progressOf(p) {
    let flow = null;
    p.messages.forEach((m) => (m.blocks || []).forEach((b) => { if (b.type === "flow") flow = b; }));
    if (flow) {
      const done = flow.steps.filter((s) => s.s === "done").length;
      return { pct: p.status === "done" && !flow.steps.some((s) => s.s === "todo") ? 100 : Math.round((done / flow.steps.length) * 100), label: t("{total}단계 중 {done}단계", { total: flow.steps.length, done }) };
    }
    return null;   // 흐름도가 없으면 진행률을 지어내지 않는다
  }

  /* 아이콘 두 가지: 대화 = 말풍선(에이전트 색), 프로젝트 = 판 하나에 칸 셋(프로젝트 색). 글자 표시는 쓰지 않는다 */
  const TALK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h12a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-6l-5 3.5V17H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z"/></svg>';
  const PROJECT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.9-5 5.5-5s4.9 1.8 5.5 5"/><path d="M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.4c1.6.7 2.7 2.3 3 4.6"/></svg>';
  const avatar = (id, cls = "") => `<span class="tile talk ${cls}" style="--ag:${color(id)}" aria-hidden="true">${TALK_SVG}</span>`;
  const projTile = (g, cls = "") => `<span class="tile proj ${cls}" style="--pc:${pcolor(g)}" aria-hidden="true">${PROJECT_SVG}</span>`;
  const ICON = {
    code: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 6l-4 4 4 4M13 6l4 4-4 4"/></svg>',
    talk: TALK_SVG, project: PROJECT_SVG,
    pencil: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
    close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    expand: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.5 4.5M2.5 13.5l4.5-4.5"/></svg>',
    shrink: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5l4-4M6.5 9.5l-4 4"/></svg>',
    check: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>',
    arrowOut: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 11l6-6M6 5h5v5"/></svg>',
    arrowIn: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11 5l-6 6M10 11H5V6"/></svg>',
    home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/></svg>',
    menu: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>',
    file: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 2.5h6.5L15.5 6.5V17a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z"/><path d="M11.5 2.5v4h4"/></svg>',
    more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>',
    folder: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.6l1.8 2H16a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z"/></svg>',
    link: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9"/></svg>',
    unlink: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.5 4.7l.9-.9a3 3 0 0 1 4.2 4.2l-2.6 2.6M8.5 15.3l-.9.9a3 3 0 0 1-4.2-4.2l2.6-2.6M3 3l14 14"/></svg>'
  };

  /* ---------- 블록 그리기 (모델은 짧은 명세, 그림은 화면이) ---------- */
  const STEP = { done: "끝남", doing: "하는 중", todo: "남음" };
  // 표 상태 칸: 에이전트는 사용자 언어로 쓰므로 여러 언어의 "좋음"을 초록으로
  const GOOD = /^(좋아요|좋음|good|ok|pass|passed|良い|良好|問題なし|好|通过)$/i;
  function renderBlock(b) {
    const vis = S.visual;
    const anim = vis === "motion" && !S.reduceMotion ? " animate" : "";
    switch (b.type) {
      case "text": return renderText(b.md);
      case "tool": return `<p class="b-tool">${ICON.gear}${esc(b.summary)}</p>`;
      case "auto": return `<p class="b-tool auto">${ICON.check}${esc(b.summary)}</p>`;
      case "error": return `<p class="b-error" role="alert">${esc(b.message)}</p>`;
      case "note": return `<p class="b-note">${esc(b.text)}</p>`;
      case "context": return `<details class="b-context"><summary>${t("다른 창 소식을 같이 보냈어요")}</summary><p>${esc(b.text).replace(/\n/g, "<br>")}</p></details>`;
      case "review": return b.ok
        ? `<div class="b-review ok">${ICON.check}<strong>${t("검토: 좋아요")}</strong></div>`
        : `<div class="b-review fix"><strong>${t("검토: 고칠 것 {n}개", { n: b.fixes.length })}</strong><ul>${b.fixes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
      case "flow":
        if (vis === "text") return `<ol class="b-plain">${b.steps.map((s) => `<li>${esc(s.t)} (${t(STEP[s.s])})</li>`).join("")}</ol>`;
        return `<p class="b-cap">${t("작업 진행 상황")}</p><ol class="b-flow${anim}" aria-label="${t("진행 단계")}">${b.steps.map((s, i) =>
          `<li class="st-${s.s}" style="--i:${i}"><span class="dot" aria-hidden="true"></span><span class="t">${esc(s.t)}</span><span class="s">${t(STEP[s.s])}</span></li>`).join("")}</ol>`;
      case "bars": {
        const max = Math.max(...b.items.map((x) => x.v));
        if (vis === "text") return `<ul class="b-plain">${b.items.map((x) => `<li>${esc(x.t)}: ${x.v}${esc(b.unit)}</li>`).join("")}</ul>`;
        return `<div class="b-bars${anim}">${b.items.map((x, i) =>
          `<div class="bar" style="--i:${i}"><span class="t">${esc(x.t)}</span><span class="track"><span class="fill" style="--w:${(x.v / max) * 100}%"></span></span><span class="v">${x.v}${esc(b.unit)}</span></div>`).join("")}</div>`;
      }
      case "table":
        return `<div class="b-table"><table><thead><tr>${b.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${b.rows.map((r) =>
          `<tr>${r.map((c, i) => i === 1 ? `<td><span class="tag ${GOOD.test(String(c).trim()) ? "ok" : "fix"}">${esc(c)}</span></td>` : `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      case "files":
        return `<p class="b-cap">${t("바뀐 파일 {n}개", { n: b.items.length })}</p><div class="b-files"><ul>${b.items.map((f) =>
          `<li>${ICON.file}${editor() ? `<button type="button" class="fn fn-open" data-act="open-file" data-file="${esc(f.name)}" title="${openWith()}">${esc(f.name)}</button>` : `<span class="fn">${esc(f.name)}</span>`}<span>${esc(f.change)}</span></li>`).join("")}</ul>${b.preview ? `<button type="button" class="btn small" data-act="preview" data-file="${esc(b.items[0].name)}">${t("결과 미리보기")}</button>` : ""}</div>`;
      case "handoff": {
        const o = agent(b.other);
        return `<div class="b-handoff ${b.dir}">
          <p class="ho-head">${b.dir === "out" ? ICON.arrowOut : ICON.arrowIn}${avatar(b.other, "xs")}<span>${b.dir === "out" ? t("<strong>{name}</strong>에게 보냄", { name: esc(o.name) }) : t("<strong>{name}</strong>에게서 받음", { name: esc(o.name) })}</span></p>
          <p>${esc(b.text)}</p></div>`;
      }
      case "permission": {
        if (b.decided === "expired") return `<p class="b-decided expired" title="${t("서버가 다시 켜져서 이 질문은 취소됐어요. 필요하면 다시 부탁해 주세요")}">${ICON.close}${t("취소됨: {title}", { title: esc(b.title) })}</p>`;
        if (b.decided) return `<p class="b-decided ${b.decided}">${b.decided === "allow" ? ICON.check + t("허용함: {title}", { title: esc(b.title) }) : ICON.close + t("거부함: {title}", { title: esc(b.title) })}${b.fromPhone ? `<span class="from-phone">${t("휴대폰에서")}</span>` : ""}${b.fromMessenger ? `<span class="from-phone">${t("메신저에서")}</span>` : ""}</p>`;
        if (REMOTE && b.confirming) return `<div class="b-perm danger confirm" id="${b.id}" tabindex="-1">
          <p class="perm-level">${t("한 번 더 확인해 주세요")}</p>
          <p class="perm-title">${esc(b.title)}</p>
          <p class="confirm-plain">${esc(b.plain)}</p>
          ${b.reasons?.length ? `<ul class="perm-reasons">${b.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
          <code>${esc(b.cmd)}</code>
          <div class="perm-btns">
            <button type="button" class="btn danger-solid" data-act="allow-sure" data-perm="${b.id}">${t("허용하기")}</button>
            <button type="button" class="btn" data-act="allow-cancel" data-perm="${b.id}">${t("그만두기")}</button>
          </div></div>`;
        const level = b.level || (b.danger ? "danger" : "caution");
        const canAlways = b.canAlways ?? !b.danger;
        return `<div class="b-perm ${level}${b.danger ? " danger" : ""}" id="${b.id}" tabindex="-1">
          ${level === "danger" ? `<p class="perm-level">${t("되돌리기 어려운 일이에요")}</p>` : ""}
          <p class="perm-title">${esc(b.title)}</p>
          <details><summary>${t("자세히")}</summary>
            <p>${esc(b.plain)}</p>
            ${b.reasons?.length ? `<ul class="perm-reasons">${b.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
            <code>${esc(b.cmd)}</code></details>
          <div class="perm-btns">
            <button type="button" class="btn ${b.danger ? "danger-outline" : "primary"}" data-act="allow" data-perm="${b.id}">${b.danger ? t("그래도 허용") : t("허용")}</button>
            <button type="button" class="btn" data-act="deny" data-perm="${b.id}">${t("거부")}</button>
            ${canAlways && !REMOTE ? `<button type="button" class="btn link" data-act="always" data-perm="${b.id}" title="${t("이 폴더에서 같은 일은 다음부터 묻지 않아요")}">${t("항상 허용")}</button>` : ""}
          </div>
</div>`;
      }
    }
    return "";
  }
  /* 에이전트 글 안의 ```dure-flow …``` 같은 짧은 명세를 화면 부품으로 바꾼다. 쓰는 중이라 아직 닫히지 않은 블록은 글로 둔다 */
  function renderText(src) {
    const out = [];
    const re = /```([\w-]*)\n([\s\S]*?)```/g;
    let last = 0, m;
    while ((m = re.exec(src))) {
      if (m.index > last) out.push(`<div class="b-text">${md(src.slice(last, m.index))}</div>`);
      const kind = m[1].startsWith("dure-") ? m[1].slice(5) : null;
      let html = null;
      if (kind === "review") {
        try { const j = JSON.parse(m[2]); const fixes = Array.isArray(j.fixes) ? j.fixes.filter((x) => typeof x === "string") : []; html = renderBlock({ type: "review", ok: j.ok === true && !fixes.length, fixes }); } catch (_) {}
      }
      if (kind === "flow" || kind === "bars") {
        try {
          const spec = JSON.parse(m[2]);
          if (kind === "flow" && Array.isArray(spec.steps)) html = renderBlock({ type: "flow", steps: spec.steps.filter((x) => x && typeof x.t === "string" && ["done", "doing", "todo"].includes(x.s)) });
          if (kind === "bars" && Array.isArray(spec.items)) html = renderBlock({ type: "bars", unit: String(spec.unit ?? ""), items: spec.items.filter((x) => x && typeof x.t === "string" && Number.isFinite(x.v)) });
        } catch (_) {}
      }
      out.push(html || `<pre class="b-code"><code>${esc(m[2])}</code></pre>`);
      last = re.lastIndex;
    }
    if (last < src.length) out.push(`<div class="b-text">${md(src.slice(last))}</div>`);
    return out.join("");
  }
  function renderMsg(m) {
    if (m.who === "me") return `<div class="msg me">${m.toGroup ? `<p class="to-group">${t("묶음 전체에")}</p>` : ""}${m.phone ? `<p class="to-group">${t("휴대폰에서")}</p>` : ""}${m.messenger ? `<p class="to-group">${t("메신저에서")}</p>` : ""}<p>${esc(m.text)}</p></div>`;
    if (m.who === "shared") return `<div class="msg shared"><p class="sh-head">${t("내가 {name}에게 한 말", { name: esc(agent(m.from).name) })}</p><p>${esc(m.text)}</p></div>`;
    return `<div class="msg agent">${m.blocks.map(renderBlock).join("")}</div>`;
  }

  /* ---------- 홈: 프로젝트별 목록 ---------- */
  const matches = (p) => {
    const q = state.query.trim().toLowerCase();
    if (!q) return true;
    const g = p.group && findGroup(p.group);
    return [agent(p.agent).name, p.folder, titleOf(p), g ? g.name : "", ...p.messages.map((m) => m.text || (m.blocks || []).map((b) => b.md || b.title || "").join(" "))].join(" ").toLowerCase().includes(q);
  };
  /* 프로젝트 폴더: 모두 같으면 그 폴더, 다르면 몇 개인지 */
  function projectFolder(g) {
    const fs = [...new Set(members(g).map((p) => p.folder))];
    return fs.length === 1 ? fs[0] : t("각자 폴더 {n}개", { n: fs.length });
  }
  /* 홈 한 줄: 대화 */
  function rowOf(p) {
    const name = titleOf(p);
    const sel = state.selected.has(p.id);
    return `<li><article class="hrow project-box${sel ? " selected" : ""}" data-id="${p.id}" data-status="${p.status}" tabindex="0" aria-label="${esc(name)}, ${stLong(p)}">
      ${avatar(p.agent, "solid")}
      <span class="hr-main"><span class="hr-top"><span class="hr-title clip">${esc(name)}</span><span class="st" data-st="${p.resting && p.status !== "error" ? "rest" : p.status}">${stShort(p)}</span></span><small class="clip">${esc(agent(p.agent).name)}</small></span>
      <span class="hr-side"><span class="hr-time num">${esc(p.updated || "")}</span></span>
    </article></li>`;
  }
  /* 홈 한 줄: 프로젝트 (대화 수, 확인 필요·일하는 중만 표시) */
  function projRowOf(g) {
    const all = members(g);
    const wait = all.filter((p) => p.status === "waiting").length, work = all.filter((p) => p.status === "working").length;
    const st = wait ? `<span class="st" data-st="waiting">${t("확인 필요 {n}", { n: wait })}</span>` : work ? `<span class="st" data-st="working">${t("일하는 중")}</span>` : "";
    const who = [...new Set(all.map((p) => agent(p.agent).name))].join(", ");
    const last = all.map((p) => p.updated || "").sort().pop() || "";
    return `<li><button type="button" class="hrow" data-act="open-group" data-group="${g.id}">
      ${projTile(g, "solid")}
      <span class="hr-main"><span class="hr-top"><span class="hr-title clip">${esc(g.name)}</span>${st}</span><small>${t("대화 {n}개", { n: all.length })}</small></span>
      <span class="hr-side"><span class="hr-time num">${esc(last)}</span><small class="clip">${esc(who)}</small></span>
    </button></li>`;
  }
  function renderHome() {
    const d = new Date();
    $("#today").textContent = DureI18n.lang === "ko" ? `${d.getMonth() + 1}월 ${d.getDate()}일 ${"일월화수목금토"[d.getDay()]}요일` : d.toLocaleDateString(DureI18n.locale, { month: "long", day: "numeric", weekday: "long" });
    const ps = state.panes;
    const n = (st) => ps.filter((p) => p.status === st).length;
    $("#status-line").hidden = !ps.length;
    $("#status-line").textContent = [t("대화 {n}개", { n: ps.length }), n("working") ? t("일하는 중 {n}개", { n: n("working") }) : "", n("waiting") ? t("확인 필요 {n}개", { n: n("waiting") }) : ""].filter(Boolean).join(", ");
    const boxes = $("#boxes");
    if (!ps.length && !state.query.trim()) { boxes.innerHTML = welcome(); return; }
    const q = state.query.trim().toLowerCase();
    const projs = state.groups.filter((g) => members(g).length && (!q || g.name.toLowerCase().includes(q) || members(g).some(matches)));
    const solo = soloPanes().filter(matches);
    const out = [];
    if (projs.length) out.push(`<section class="hblock">
        <h3 class="hb-label">${t("프로젝트")}</h3>
        <ul class="rows">${projs.map(projRowOf).join("")}</ul></section>`);
    if (solo.length) out.push(`<section class="hblock">
        <h3 class="hb-label">${t("대화")}</h3>
        <ul class="rows">${solo.map(rowOf).join("")}</ul></section>`);
    boxes.innerHTML = out.join("") || `<div class="boxes-empty"><p>${t("\"{q}\"{ga} 들어간 프로젝트나 대화가 없어요.", { q: esc(state.query.trim()), ga: josa(state.query.trim(), "이", "가").slice(state.query.trim().length) })}</p>
         <button class="btn" data-act="clear-search">${t("찾기 지우기")}</button></div>`;
  }
  /* 처음 쓰는 사람: 한 문장 + 이 컴퓨터에서 찾은 에이전트 + 시작 버튼 */
  function welcome() {
    const ready = agents().filter(canTalk);
    const list = API && !serverAgents ? `<li class="wa-none">${t("이 컴퓨터의 에이전트를 찾는 중이에요…")}</li>`
      : ready.length ? ready.map((a) => `<li>${avatar(a.id, "sm")}<span>${esc(a.name)}</span><small>${PERM_MODES.find((m) => m.id === perm(a.id)).name}</small></li>`).join("")
      : `<li class="wa-none">${t("설치된 에이전트를 찾지 못했어요. 설정 → 에이전트에서 다시 찾아 주세요.")}</li>`;
    return `<section class="welcome" aria-label="${t("시작하기")}">
      <h2 class="welcome-title">${t("에이전트에게 첫 일을 맡겨 보세요")}</h2>
      <p class="welcome-sub">${t("대화 하나에서 에이전트 하나가 고른 폴더 안에서만 일해요. 파일을 고치거나 명령을 실행하기 전에는 꼭 물어봐요. 여러 에이전트를 같이 쓰려면 프로젝트로 시작하세요.")}</p>
      <p class="welcome-h">${t("이 컴퓨터에서 쓸 수 있는 에이전트")}</p>
      <ul class="welcome-agents">${list}</ul>
      <div class="welcome-acts"><button type="button" class="btn primary" data-act="new">${t("새 대화")}</button><button type="button" class="btn" data-act="new-project">${t("새 프로젝트")}</button></div>
    </section>`;
  }

  /* ---------- 대화 화면 ---------- */
  function workPanes() {
    if (state.view.startsWith("pane:")) { const p = findPane(state.view.slice(5)); return p ? [p] : []; }
    const g = findGroup(state.view); return g ? members(g) : [];
  }
  function paneNotes(p) {
    let out = "";
    const g = p.group && findGroup(p.group);
    if (g && g.way === "together") {
      const same = members(g).filter((q) => q.folder === p.folder);
      if (same.length > 1) out += same[0] === p ? `<span class="note">${t("지금 고치는 차례")}</span>` : `<span class="note">${t("차례 기다리는 중")}</span>`;
    }
    if (!g) {
      const others = soloPanes().filter((q) => q !== p && q.folder === p.folder);
      if (others.length) out += `<span class="note warn">${t("같은 폴더를 {names}도 써요. 프로젝트로 묶어 두면 안전해요", { names: esc(others.map((o) => agent(o.agent).name).join(", ")) })}</span>`;
    }
    if (perm(p.agent) !== "ask") out += `<span class="note">${t("권한: {mode}", { mode: PERM_MODES.find((m) => m.id === perm(p.agent)).name })}</span>`;
    return out;
  }
  function renderPane(p) {
    const a = agent(p.agent);
    const isMax = state.maxId === p.id;
    const sel = state.selected.has(p.id);
    const notes = paneNotes(p);
    const g = p.group && findGroup(p.group);
    const otherFolder = g && new Set(members(g).map((q) => q.folder)).size > 1 ? `<span class="folder" title="${esc(p.folder)}">${ICON.folder}<span class="clip">${esc(base(p.folder))}</span></span>` : "";
    const sub = g && p.title ? `<span class="clip">${esc(p.title)}</span>` : "";
    return `<article class="pane${isMax ? " max" : ""}${sel ? " selected" : ""}" data-id="${p.id}" data-status="${p.status}" style="--agent:${color(p.agent)}" aria-label="${t("{name} 대화", { name: esc(a.name) })}">
      <header class="pane-head">
        ${avatar(p.agent)}
        <div class="who">
          <h2 class="agent-name">${esc(a.name)}</h2>
          ${sub || otherFolder ? `<p class="meta">${sub}${otherFolder}</p>` : ""}
        </div>
        ${roleChip(p)}
        <p class="status" role="status" title="${stLong(p)}"><span class="dot" aria-hidden="true"></span>${stShort(p)}</p>
        <details class="pane-tools">
          <summary class="icon-btn" aria-label="${t("더 보기")}" title="${t("더 보기")}">${ICON.more}</summary>
          <div class="pt-menu" role="menu">
          ${editor() ? `<button type="button" role="menuitem" data-act="open-editor">${ICON.code}${openWith()}</button>` : ""}
          ${p.group
            ? `<button type="button" role="menuitem" data-act="leave">${ICON.unlink}${t("프로젝트에서 빼기")}</button>`
            : `<button type="button" role="menuitem" data-act="select" aria-pressed="${sel}">${ICON.link}${t("프로젝트로 묶을 대화로 고르기")}</button>`}
          ${workPanes().length > 1 ? `<button type="button" role="menuitem" data-act="max">${isMax ? ICON.shrink : ICON.expand}${isMax ? t("원래 크기로") : t("크게 보기")}</button>` : ""}
          <button type="button" role="menuitem" class="danger" data-act="close">${ICON.close}${t("대화 닫기")}</button>
          </div>
        </details>
      </header>
      ${notes ? `<div class="pane-notes">${notes}</div>` : ""}
      <div class="msgs">${p.messages.map(renderMsg).join("") || `<p class="empty">${t("아직 주고받은 말이 없어요. 아래에 부탁할 일을 적어 보세요.")}</p>`}</div>
      <form class="composer">
        <textarea rows="1" placeholder="${t("{name}에게 부탁하기", { name: esc(a.name) })}" aria-label="${t("{name}에게 보낼 내용", { name: esc(a.name) })}"></textarea>
        <button class="btn small" type="submit">${t("보내기")}</button>
      </form>
      ${p.tokens ? `<footer class="pane-foot">${t("이번 대화 약 {n} 토큰", { n: p.tokens.toLocaleString(DureI18n.locale) })}</footer>` : ""}
    </article>`;
  }
  function renderWork() {
    const g = findGroup(state.view);
    const list = workPanes();
    const h = $("#work-title");
    if (h.contentEditable !== "plaintext-only") h.textContent = g ? g.name : list[0] ? titleOf(list[0]) : "";
    $("#work-mark").innerHTML = g ? projTile(g, "solid lg") : list[0] ? avatar(list[0].agent, "solid lg") : "";
    $("#work-path").textContent = g ? projectFolder(g) : list[0] ? list[0].folder : "";
    renderGroupBar(g);
    const box = $("#panes");
    const scrolls = {}, drafts = {};
    const focusedId = document.activeElement?.matches?.(".composer textarea") ? document.activeElement.closest(".pane").dataset.id : null;
    const atBottom = {};
    $$(".pane", box).forEach((el) => {
      const m = $(".msgs", el);
      scrolls[el.dataset.id] = m.scrollTop;
      atBottom[el.dataset.id] = m.scrollHeight - m.scrollTop - m.clientHeight < 80;   // 맨 아래를 보고 있었으면 새 내용을 따라간다
      drafts[el.dataset.id] = $(".composer textarea", el).value;
    });
    if (state.maxId && !list.some((p) => p.id === state.maxId)) state.maxId = null;
    box.classList.toggle("has-max", !!state.maxId);
    box.classList.toggle("single", list.length === 1);
    box.innerHTML = list.map(renderPane).join("");
    fitCols();
    $$(".pane", box).forEach((el) => {
      const m = $(".msgs", el);
      m.scrollTop = !(el.dataset.id in scrolls) || atBottom[el.dataset.id] ? m.scrollHeight : scrolls[el.dataset.id];
      const ta = $(".composer textarea", el);
      if (drafts[el.dataset.id]) ta.value = drafts[el.dataset.id];
      if (focusedId === el.dataset.id) ta.focus({ preventScroll: true });
    });
  }
  function renderGroupBar(g) {
    const bar = $("#view-bar");
    if (!g) { bar.innerHTML = ""; delete bar.dataset.key; bar.hidden = true; return; }
    bar.hidden = false;
    const ms = members(g);
    const two = ms.length >= 2;
    const folders = [...new Set(ms.map((p) => p.folder))];
    const makerFolder = (findPane(g.maker) || ms[0]).folder;
    // 막대 내용이 그대로면 다시 그리지 않는다 (입력 중인 글자·포커스 유지)
    const run = (state.runs || {})[g.id];
    const key = JSON.stringify([g, ms.map((p) => [p.id, p.agent, p.folder]), S.agentColors, run, editor()?.id]);
    if (bar.dataset.key === key) return;
    bar.dataset.key = key;
    const draft = $(".gcompose input", bar)?.value || "";
    const open = $(".gset", bar)?.open ? " open" : "";
    const wayLine = g.way === "split" ? t("{name}만 파일을 고치고, 나머지는 검토해요", { name: esc(agent((findPane(g.maker) || ms[0]).agent).name) }) : t("모두 같이 고쳐요");
    const step = run && g.way === "split" ? `<span class="gbar-run${run.step === "stopped" ? " stop" : ""}">${t({ make: "만드는 중", fix: "고치는 중", review: "검토 중", "await-review": "검토 기다림", stopped: "상한에서 멈춤", passed: "검토 통과" }[run.step] || "")}, handoff ${run.round}/${run.limit?.rounds ?? 2}</span>` : "";
    bar.innerHTML = `<div class="gbar">
      <p class="gbar-sum">${two ? `<span class="gbar-way">${WAY[g.way]}</span>${wayLine}${step}` : t("대화가 하나예요. 대화를 더하면 Maker, Reviewer로 같이 일해요.")}</p>
      <div class="gbar-row">
        <span class="gbar-acts">
        ${run?.step === "stopped" ? `<button type="button" class="btn small primary" data-act="group-continue">${t("계속하기")}</button>` : ""}
        ${two && g.way === "split" && g.auto === false && ms.some((p) => p.live) && (!run || run.step === "await-review" || run.step === "passed") ? `<button type="button" class="btn small" data-act="group-review">${t("검토 맡기기")}</button>` : ""}
        <button type="button" class="btn small" data-act="add-to-project">${ICON.plus}${t("대화 추가")}</button>
        ${editor() ? `<button type="button" class="btn small" data-act="open-editor-group">${ICON.code}${openWith()}</button>` : ""}
        <details class="gset"${open}>
          <summary class="btn small">${ICON.gear}${t("프로젝트 설정")}</summary>
          <div class="gset-body">
            <div class="gset-colors" role="group" aria-label="${t("프로젝트 색")}">
              ${PROJECT_COLORS.map((c) => `<button type="button" class="swatch" style="--pc:${c}" data-act="pcolor" data-color="${c}" aria-pressed="${pcolor(g) === c}" aria-label="${t("색 {c}", { c })}"></button>`).join("")}
            </div>
            ${two ? `<div class="seg" role="group" aria-label="${t("같이 일하는 방식")}">
              ${Object.entries(WAY).map(([k, v]) => `<button type="button" data-act="way" data-way="${k}" aria-pressed="${g.way === k}">${v}</button>`).join("")}
            </div>` : ""}
            ${two && g.way === "split" ? `<label class="maker">Maker <select data-act="maker">${ms.map((p) => `<option value="${p.id}"${g.maker === p.id ? " selected" : ""}>${esc(agent(p.agent).name)}</option>`).join("")}</select></label>` : ""}
            ${two && g.way === "split" ? `<label class="check"><input type="checkbox" data-act="auto"${g.auto !== false ? " checked" : ""}> ${t("끝나면 Reviewer에게 자동 handoff")}</label>` : ""}
            <div class="gset-row">
              <button type="button" class="btn small link" data-act="rename">${t("이름 바꾸기")}</button>
              <button type="button" class="btn small link danger" data-act="ungroup">${t("프로젝트 해제")}</button>
            </div>
          </div>
        </details></span>
        ${two ? `<form class="gcompose">
          <input type="text" placeholder="${t("프로젝트 전체에 부탁하기")}" aria-label="${t("프로젝트 전체에 보낼 내용")}" value="${esc(draft)}">
          <button class="btn small" type="submit">${t("모두에게")}</button>
        </form>` : ""}
      </div>
      ${folders.length > 1 && !g.keepFolders ? `<div class="gnotice" role="note">
        <span>${t("폴더가 서로 달라요. 같은 일을 하려면 한 폴더로 모으는 게 안전해요.")}</span>
        <button type="button" class="btn small" data-act="merge-folder">${t("{folder} 폴더로 모으기", { folder: esc(base(makerFolder)) })}</button>
        <button type="button" class="btn small link" data-act="keep-folder">${t("각자 폴더 그대로")}</button></div>` : ""}</div>`;
  }
  function fitCols() {
    const box = $("#panes");
    const fit = Math.max(1, Math.floor(box.clientWidth / 340) || 1);
    box.style.setProperty("--cols", Math.min(fit, 3, Math.max(1, workPanes().length)));   // 칸 수는 창 수와 화면 폭으로 저절로
  }
  window.addEventListener("resize", () => { if (state.view !== "home") fitCols(); });

  /* ---------- 왼쪽 줄: 홈 / 프로젝트 / 대화. 평소엔 아이콘, 올리면 이름 ---------- */
  function renderSide() {
    const active = (v) => state.view === v;
    const waitDot = '<span class="wait-dot" aria-hidden="true"></span>';
    const talk = (p) => `<button type="button" class="app-sidebar-link agent-link${active(`pane:${p.id}`) ? " active" : ""}${state.selected.has(p.id) ? " selected" : ""}" data-act="open-pane" data-pane="${p.id}" title="${esc(titleOf(p))}">
        ${avatar(p.agent, "solid")}${p.status === "waiting" ? waitDot : ""}
        <span class="label"><span class="label-name">${esc(titleOf(p))}</span><span class="label-sub">${esc(agent(p.agent).name)}${p.status === "waiting" ? ", " + t("확인 필요") : ""}</span></span></button>`;
    const proj = (g) => { const ms = members(g), wait = ms.filter((p) => p.status === "waiting").length;
      return `<button type="button" class="app-sidebar-link proj-link${active(g.id) ? " active" : ""}" data-act="open-group" data-group="${g.id}" title="${esc(g.name)}">
        ${projTile(g, "solid")}${wait ? waitDot : ""}
        <span class="label"><span class="label-name">${esc(g.name)}</span><span class="label-sub">${wait ? t("확인 필요 {n}개", { n: wait }) : t("대화 {n}개", { n: ms.length })}</span></span></button>`; };
    const pinned = document.body.classList.contains("side-pinned");
    const pinText = t(innerWidth <= 520 ? "메뉴 닫기" : pinned ? "메뉴 접기" : "메뉴 펼쳐 두기");
    /* 빈 칸은 감춘다. ＋는 맨 아래 하나, 누르면 새 대화 / 새 프로젝트를 고른다 */
    const projs = state.groups.filter((g) => members(g).length), solos = soloPanes();
    const head = (text) => `<p class="side-group"><span class="rule" aria-hidden="true"></span><span class="label">${text}</span></p>`;
    $("#side-panel").innerHTML = `
      <button type="button" class="app-sidebar-link${active("home") ? " active" : ""}" data-act="home" title="${t("홈")}"><span class="tile plain" aria-hidden="true">${ICON.home}</span><span class="label"><span class="label-name">${t("홈")}</span></span></button>
      ${projs.length ? head(t("프로젝트")) + projs.map(proj).join("") : ""}
      ${solos.length ? head(t("대화")) + solos.map(talk).join("") : ""}
      <details class="side-add">
        <summary class="app-sidebar-link side-new" title="${t("새로 만들기")}"><span class="tile add" aria-hidden="true">${ICON.plus}</span><span class="label"><span class="label-name">${t("새로 만들기")}</span></span></summary>
        <div class="side-add-menu" role="menu">
          <button type="button" role="menuitem" data-act="new">${TALK_SVG}<span><b>${t("새 대화")}</b><small>${t("에이전트 하나와 이야기해요")}</small></span></button>
          <button type="button" role="menuitem" data-act="new-project">${PROJECT_SVG}<span><b>${t("새 프로젝트")}</b><small>${t("여러 에이전트가 같이 일해요")}</small></span></button>
        </div>
      </details>
      <div class="side-foot">
        <button type="button" class="app-sidebar-link side-pin" data-act="side-pin" aria-pressed="${pinned}" title="${pinText}"><span class="tile plain" aria-hidden="true">${ICON.menu}</span><span class="label"><span class="label-name">${pinText}</span></span></button>
      </div>`;
  }

  /* ---------- 오른쪽: 에이전트 소식 (권한 요청 먼저) ---------- */
  function lastAgentText(p) {
    for (let i = p.messages.length - 1; i >= 0; i--) {
      const m = p.messages[i];
      if (m.who !== "agent") continue;
      const tb = (m.blocks || []).find((b) => b.type === "text" && b.md);
      if (tb) return plain(tb.md.replace(/```dure-(\w+)[\s\S]*?(```|$)/g, (_, k) => ` (${t(k === "bars" ? "막대그림" : k === "review" ? "검토 결과" : "흐름도")}) `).replace(/```[\s\S]*?(```|$)/g, ` (${t("코드")}) `)).replace(/\s+/g, " ").trim();
    }
    return "";
  }
  function renderMessages() {
    // 지금 보고 있는 작업 창의 질문은 그 창에 이미 있으니 여기엔 다시 쓰지 않는다
    const shown = new Set(state.view === "home" ? [] : workPanes().map((p) => p.id));
    const allReqs = pendingList();
    const reqs = allReqs.filter(({ p }) => !shown.has(p.id));
    const news = state.panes.filter((p) => lastAgentText(p)).sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
    const box = (p, inner, cls = "") => `<div class="message-box ${cls}" data-act="open-pane" data-pane="${p.id}" tabindex="0">
        ${avatar(p.agent)}
        <div class="message-content">
          <div class="message-header">
            <div class="name">${esc(p.group && findGroup(p.group) ? findGroup(p.group).name : titleOf(p))}</div>
            <span class="message-time">${esc(p.updated || "")}</span>
          </div>${inner}
        </div></div>`;
    $("#messages-list").innerHTML =
      reqs.map(({ p, b }) => box(p, `
          <p class="message-line ask${b.danger ? " danger" : ""}">${esc(b.title)}</p>
          <div class="ask-btns">
            <button type="button" class="btn small ${b.danger ? "danger-outline" : "primary"}" data-act="msg-allow" data-pane="${p.id}" data-perm="${b.id}">${b.danger ? t("그래도 허용") : t("허용")}</button>
            <button type="button" class="btn small" data-act="msg-deny" data-pane="${p.id}" data-perm="${b.id}">${t("거부")}</button>
          </div>`, "request")).join("") +
      news.map((p) => box(p, `<p class="message-line">${esc(lastAgentText(p))}</p>`)).join("") ||
      `<p class="messages-empty">${t("아직 소식이 없어요.")}</p>`;
    const count = $("#bell-count");
    count.hidden = !allReqs.length; count.textContent = allReqs.length;
  }

  function renderSelBar() {
    const n = state.selected.size;
    const bar = $("#sel-bar");
    bar.hidden = n === 0 && !state.modDown;
    bar.classList.toggle("holding", !!state.modDown);
    $("#sel-count").textContent = state.modDown
      ? (n === 0 ? t("{mod}를 누른 채 묶을 대화를 클릭하세요", { mod: MOD }) : n === 1 ? t("대화 1개 고름. 하나 더 클릭하세요") : t("대화 {n}개 고름. 손을 떼면 프로젝트가 돼요", { n }))
      : (n < 2 ? t("대화 {n}개 고름. 하나 더 고르세요", { n }) : t("대화 {n}개 고름", { n }));
    $("#sel-group").disabled = n < 2;
  }

  function render() {
    if (state.view !== "home" && !workPanes().length) state.view = "home";
    const home = state.view === "home";
    $("#home-view").hidden = !home;
    $("#work-view").hidden = home;
    document.body.classList.toggle("on-work", !home);
    if (home) renderHome(); else renderWork();
    renderSide(); renderMessages(); renderSelBar();
    document.body.classList.toggle("no-news", API && !state.panes.length);   // 대화가 없으면 소식판도 비어 있으니 접는다
    syncGroups();
    DureI18n.translateDom(document.body);   // 빠뜨린 고정 글 대비
  }
  /* 프로젝트 구성은 서버가 갖는다 (서버가 역할을 지킴). 화면에서 바꾸면 통째로 보내고, 서버가 알려 주면 따른다 */
  let layoutLoaded = false;
  let serverGroups = "[]";
  const liveGroups = () => state.groups.map((g) => ({ id: g.id, name: g.name, way: g.way, maker: g.maker, auto: g.auto !== false, color: g.color || "", members: state.panes.filter((p) => p.live && !p.opening && p.group === g.id).map((p) => p.id) })).filter((g) => g.members.length >= 1);
  /* 서버가 아직 열지 않은 대화(opening)는 프로젝트 구성에 넣지 않는다. 열리면(opened) 그때 보낸다 */
  function syncGroups() {
    if (!API || !layoutLoaded) return;   // 서버 구성을 받기 전에 빈 구성으로 덮어쓰지 않게
    const next = JSON.stringify(liveGroups());
    if (next === serverGroups) return;
    serverGroups = next;
    wsSend({ t: "groups", groups: JSON.parse(next) });
  }
  function applyServerGroups(groups, runs) {
    serverGroups = JSON.stringify(groups.map(({ id, name, way, maker, auto, color, members }) => ({ id, name, way, maker, auto, color: color || "", members })));
    state.runs = runs || {};
    const opening = (gid) => state.panes.some((p) => p.opening && p.group === gid);
    state.groups = state.groups.filter((g) => opening(g.id) || (!state.panes.some((p) => p.live && p.group === g.id) && !groups.some((x) => x.id === g.id)));   // 예시 대화 프로젝트·여는 중인 프로젝트는 그대로
    state.panes.forEach((p) => { if (p.live && !p.opening) p.group = null; });
    for (const g of groups) {
      const keep = findGroup(g.id);
      if (keep) Object.assign(keep, { name: g.name, way: g.way, maker: g.maker, auto: g.auto, color: g.color || keep.color });
      else state.groups.push({ id: g.id, name: g.name, way: g.way, maker: g.maker, auto: g.auto, color: g.color || nextColor() });
      g.members.forEach((id) => { const p = findPane(id); if (p) p.group = g.id; });
      const n = +String(g.id).replace(/\D/g, ""); if (n >= state.nextId) state.nextId = n + 1;
    }
  }
  function applyLayout() {
    const L = S.layout || { groups: [], pg: {} };
    for (const g of L.groups || []) {
      const members = state.panes.filter((p) => p.live && L.pg[p.id] === g.id);
      if (members.length < 2) continue;   // 창이 닫혀 하나만 남은 예전 묶음은 풀어 둔다
      if (!findGroup(g.id)) state.groups.push({ ...g, color: g.color || nextColor() });
      members.forEach((p) => (p.group = g.id));
      const n = +String(g.id).replace(/\D/g, ""); if (n >= state.nextId) state.nextId = n + 1;
    }
  }
  /** 메신저 알림의 "두레에서 열기" (주소 끝 #pane=…): 그 대화로 바로 간다. 주소에서는 지운다 */
  function openFromHash() {
    const rep = /^#report=([A-Za-z0-9_-]{1,40})\.(\d{10,16})$/.exec(location.hash);
    if (rep) { history.replaceState(null, "", location.pathname + location.search); openReport(rep[1], Number(rep[2])); return; }
    const want = /^#pane=([A-Za-z0-9_-]{1,40})$/.exec(location.hash);
    if (!want) return;
    history.replaceState(null, "", location.pathname + location.search);
    const q = findPane(want[1]);
    if (q) { state.view = openOf(q); state.maxId = null; }
  }
  addEventListener("hashchange", () => { if (/^#(pane|report)=/.test(location.hash)) { openFromHash(); render(); } });

  /* ---------- 보고서: 부탁 하나부터 끝날 때까지를 한 장으로 (메신저 알림의 "보고서 보기") ---------- */
  const dRep = $("#dlg-report");
  function reportOf(p, at) {
    const i = p.messages.findIndex((m) => m.who === "me" && m.at === at);
    if (i < 0) return null;
    const me = p.messages[i];
    let j = p.messages.findIndex((m, k) => k > i && m.who === "me");
    if (j < 0) j = p.messages.length;
    const blocks = p.messages.slice(i + 1, j).flatMap((m) => m.blocks || []);
    const files = new Map();
    const base = (f) => String(f).split(/[\\/]/).pop();
    blocks.forEach((b) => {   // 실제로 쓴 파일(도구) + 에이전트가 적은 바뀐 파일 목록
      if (b.type === "tool" && b.file) files.set(base(b.file), b.name === "Write" ? t("씀") : /Edit/.test(b.name || "") ? t("고침") : files.get(base(b.file)) || "");
      if (b.type === "files") (b.items || []).forEach((f) => { if (f.name && !files.get(base(f.name))) files.set(base(f.name), f.change || ""); });
    });
    let answer = "";
    for (const m of p.messages.slice(i + 1, j).reverse()) { const tx = (m.blocks || []).filter((b) => b.type === "text").map((b) => b.md).join("\n\n").trim(); if (tx) { answer = tx; break; } }
    return { me, files: [...files], answer, asks: blocks.filter((b) => b.type === "permission" || b.type === "auto"), error: blocks.find((b) => b.type === "error") };
  }
  function openReport(paneId, at) {
    const p = findPane(paneId);
    const r = p && reportOf(p, at);
    if (!r) { if (p) { state.view = openOf(p); state.maxId = null; } toast(t("이 보고서는 더 이상 없어요. 대화에서 확인해 주세요.")); return; }
    const when = new Date(at).toLocaleTimeString(DureI18n.locale, { hour: "numeric", minute: "2-digit" });
    const status = r.error ? `<span class="tag fix">${t("문제가 생김")}</span>` : r.me.endAt ? `<span class="tag ok">${t("끝남")}</span>` : `<span class="tag">${t("하는 중")}</span>`;
    const took = r.me.endAt ? Math.round((r.me.endAt - at) / 60000) : null;
    const LV = { danger: t("위험"), caution: t("주의"), normal: t("보통") };
    const DEC = { allow: t("허용"), deny: t("거부"), expired: t("답하지 못함") };
    const ask = (b) => b.type === "auto"
      ? `<li><span class="rp-dot normal" aria-hidden="true"></span><span><b>${esc(b.summary)}</b></span></li>`
      : `<li><span class="rp-dot ${b.level}" aria-hidden="true"></span><span><b>${esc(b.title)}</b><small>${LV[b.level] || ""} · ${b.decided ? DEC[b.decided] + (b.fromPhone ? " " + t("(휴대폰에서)") : b.fromMessenger ? " " + t("(메신저에서)") : "") : t("아직 답하지 않음")}</small></span></li>`;
    $("#report-body").innerHTML = `
      <div class="rp-card"><p class="rp-title">${esc(titleOf(p))}</p><p class="rp-meta">${status}<span class="tag">${esc(agent(p.agent).name)}</span>${took !== null ? `<span class="tag">${took < 1 ? t("1분 안") : t("{n}분", { n: took })}</span>` : ""}<span class="tag">${esc(when)}</span>${r.me.tokens ? `<span class="tag">${t("토큰 {n}", { n: r.me.tokens.toLocaleString() })}</span>` : ""}</p></div>
      <div class="rp-card"><p class="rp-h">${t("내가 부탁한 것")}</p><blockquote class="rp-quote">${esc(r.me.text).replace(/\n/g, "<br>")}</blockquote></div>
      ${r.answer ? `<div class="rp-card"><p class="rp-h">${t("에이전트의 마지막 답")}</p>${r.answer.length > 240 ? `<div class="rp-short">${renderText(r.answer.slice(0, 240) + "…")}</div><details class="rp-more"><summary>${t("전체 보기")}</summary>${renderText(r.answer)}</details>` : renderText(r.answer)}</div>` : ""}
      ${r.error ? `<div class="rp-card">${renderBlock(r.error)}</div>` : ""}
      <div class="rp-card"><p class="rp-h">${t("바뀐 파일 {n}개", { n: r.files.length })}</p>${r.files.length ? `<ul class="rp-files">${r.files.map(([f, how]) => `<li><code>${esc(f)}</code>${how ? `<span class="tag">${esc(how)}</span>` : ""}</li>`).join("")}</ul>` : `<p class="hint">${t("바뀐 파일이 없어요.")}</p>`}</div>
      ${r.asks.length ? `<div class="rp-card"><p class="rp-h">${t("물어본 것 {n}개", { n: r.asks.length })}</p><ul class="rp-asks">${r.asks.map(ask).join("")}</ul></div>` : ""}`;
    dRep.dataset.pane = p.id;
    if (!dRep.open) dRep.showModal();
  }
  dRep?.addEventListener("click", (e) => {
    if (e.target.closest('[data-act="report-open"]')) { const p = findPane(dRep.dataset.pane); dRep.close(); if (p) go(openOf(p)); }
  });
  function go(view) { state.view = view; state.maxId = null; closeSide(); render(); $("#main").scrollTop = 0; }

  /* ---------- 가짜 에이전트 동작 ---------- */
  function agentReply(p, blocks, extraTokens) {
    p.status = "working"; render();
    setTimeout(() => {
      const msg = { who: "agent", blocks: [] };
      p.messages.push(msg);
      const [first, ...rest] = blocks;
      const finish = () => {
        msg.blocks.push(...rest);
        const pend = p.messages.some((m) => (m.blocks || []).some((b) => b.type === "permission" && !b.decided));
        p.status = pend ? "waiting" : "done"; p.tokens += extraTokens; p.updated = nowHM(); render();
        notify(p, p.status);
        const el = $(`.pane[data-id="${p.id}"] .msgs`); if (el) el.scrollTop = el.scrollHeight;
      };
      if (first && first.type === "text") {
        const full = first.md; const b = { type: "text", md: "" }; msg.blocks.push(b);
        let i = 0;
        const step = () => {
          i = Math.min(full.length, i + 3); b.md = full.slice(0, i); render();
          const el = $(`.pane[data-id="${p.id}"] .msgs`); if (el) el.scrollTop = el.scrollHeight;
          if (i < full.length) setTimeout(step, S.reduceMotion ? 0 : 28); else finish();
        };
        step();
      } else { if (first) rest.unshift(first); finish(); }
    }, 700);
  }

  /* 끝났거나 내 확인이 필요할 때 알린다. 기본은 그 창을 보고 있지 않을 때만 */
  function notify(p, kind) {
    if (kind === "done" && !S.notifyDone) return;
    if (kind === "waiting" && !S.notifyWait) return;
    const seeing = !document.hidden && state.view !== "home" && workPanes().includes(p) && !(state.maxId && state.maxId !== p.id);
    if (S.notifyWhen === "away" && seeing) return;
    const name = agent(p.agent).name;
    const msg = kind === "done" ? t("{name}가 일을 끝냈어요.", { name }) : t("{name}가 내 확인을 기다려요.", { name });
    toast(msg, t("보기"), () => go(openOf(p)));
    try { if (document.hidden && "Notification" in window && Notification.permission === "granted") new Notification(t("두레"), { body: msg }); } catch (_) {}
    if (S.notifySound) beep();
  }
  function beep() {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = 880; g.gain.setValueAtTime(0.08, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.25);
      o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.26);
    } catch (_) {}
  }

  function repliesFor(p, text) {
    let blocks = structuredClone(M.replies[p.agent] || M.replies.default);
    if (S.visual === "text" || (S.when === "ask" && !/그림|도표|보여/.test(text))) blocks = blocks.filter((b) => b.type === "text" || b.type === "table");
    return blocks;
  }
  /* 묶음 안의 창에 한 말은 다른 창도 같이 본다 */
  function send(p, text) {
    const g = p.group && findGroup(p.group);
    if (g && !p.live) members(g).filter((q) => q !== p).forEach((q) => q.messages.push({ who: "shared", from: p.agent, text }));
    if (p.live) {   // 묶음이면 서버가 다른 창 소식을 짧게 붙여 보낸다   // 실제 에이전트: 서버에 보내고, 내 말은 서버가 기록해 되돌려 줄 때 그린다
      if (!wsSend({ t: "send", paneId: p.id, text })) toast(t("서버와 연결이 끊겼어요. 잠시 뒤 다시 보내 주세요."));
      p.status = "working"; render(); return;
    }
    p.messages.push({ who: "me", text });
    agentReply(p, repliesFor(p, text), 380 + Math.round(Math.random() * 400));
  }
  /* 묶음 전체에 부탁: 만들기 담당(같이 방식이면 모두)이 일하고, 나머지는 검토할 준비 */
  function sendGroup(g, text) {
    const makerName = agent((findPane(g.maker) || members(g)[0]).agent).name;
    if (members(g).some((p) => p.live)) {   // 서버가 역할대로 보낸다: 역할 분담이면 만들기 담당 → 끝나면 검토로 자동 넘김
      if (!wsSend({ t: "group-send", groupId: g.id, text })) toast(t("서버와 연결이 끊겼어요. 잠시 뒤 다시 보내 주세요."));
      return render();
    }
    members(g).forEach((p) => {
      p.messages.push({ who: "me", text, toGroup: true });
      const works = g.way === "together" || g.maker === p.id;
      const blocks = works ? repliesFor(p, text)
        : [{ type: "text", md: `같이 볼게요. **${makerName}**가 만들면 검토해서 의견을 보낼게요.` }];   // i18n? 예시 에이전트의 답 (대화 내용)
      agentReply(p, blocks, works ? 420 : 120);
    });
  }
  function findPerm(p, id) { let b; (p?.messages || []).forEach((m) => (m.blocks || []).forEach((x) => { if (x.id === id) b = x; })); return b; }
  function decide(p, permId, how, sure) {
    const b = findPerm(p, permId);
    if (!b) return;
    // 휴대폰: 위험한 일은 내용을 다시 보여 주고 한 번 더 눌러야 허용 (서버도 sure 없이는 받지 않음)
    if (REMOTE && b.danger && how !== "deny" && !sure) { b.confirming = true; render(); return; }
    b.decided = how === "deny" ? "deny" : "allow";
    if (REMOTE) b.fromPhone = true;
    if (p.live) {   // 실제 에이전트에 답을 보낸다 ("항상 허용"은 M3에서 폴더별로 기억)
      wsSend({ t: "permission", paneId: p.id, id: permId, allow: how !== "deny", always: how === "always" && !REMOTE, ...(sure ? { sure: true } : {}) });
      if (how === "always") toast(t("{folder} 폴더에서 같은 일은 다음부터 묻지 않아요. 설정에서 언제든 지울 수 있어요.", { folder: base(p.folder) }));
      p.status = "working"; render(); return;
    }
    if (how === "always") toast(t("{folder} 폴더에서는 같은 요청을 다시 묻지 않아요.", { folder: base(p.folder) }));
    const reply = how === "deny"   // i18n? 예시 에이전트의 답 (대화 내용)
      ? [{ type: "text", md: "알겠어요. 그 일은 하지 않고 다른 방법을 찾을게요." }]
      : [{ type: "text", md: b.danger ? "14장을 지웠어요. 남은 사진은 **112장**이에요." : "설치했어요. 이어서 디자인을 마무리할게요." }];
    agentReply(p, reply, 240);
  }

  /* ---------- 실제 에이전트와 연결 (WebSocket) ---------- */
  let ws = null, wsTimer = null, wsTries = 0;
  function wsSend(obj) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; } return false; }
  function connect() {
    if (!API) return;
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => { wsTries = 0; wsSend({ t: "attach" }); };
    ws.onmessage = (m) => { let d; try { d = JSON.parse(m.data); } catch (_) { return; } onServer(d); };
    ws.onclose = () => { clearTimeout(wsTimer); wsTimer = setTimeout(connect, Math.min(5000, 500 * 2 ** wsTries++)); };
  }
  /* 권한 질문을 쉬운 말로 (위험 분류·자세한 설명은 M3) */
  function permText(tool, input) {
    const file = input.file_path || input.path || "";
    const name = file ? String(file).split("/").pop() : "";
    switch (tool) {
      case "Write": return { title: t("{name} 파일을 만들어도 될까요?", { name }), plain: t("작업 폴더에 새 파일을 만들거나 덮어써요."), cmd: `${file}\n${String(input.content ?? "").slice(0, 400)}` };
      case "Edit": case "MultiEdit": return { title: t("{name} 파일을 고쳐도 될까요?", { name }), plain: t("작업 폴더의 파일 내용을 바꿔요."), cmd: String(file) };
      case "Bash": return { title: t("명령을 실행해도 될까요?"), plain: String(input.description || t("컴퓨터에서 명령을 실행해요.")), cmd: String(input.command ?? "") };
      case "WebFetch": case "WebSearch": return { title: t("인터넷에서 찾아봐도 될까요?"), plain: t("인터넷 주소를 열어 내용을 읽어요."), cmd: String(input.url ?? input.query ?? "") };
      default: return { title: t("{tool} 기능을 써도 될까요?", { tool }), plain: t("에이전트가 이 기능을 쓰려고 해요."), cmd: JSON.stringify(input).slice(0, 600) };
    }
  }
  /* 서버 이벤트 하나를 그 창의 대화에 반영한다 */
  function applyEvent(p, e) {
    const lastMe = () => { for (let i = p.messages.length - 1; i >= 0; i--) if (p.messages[i].who === "me") return p.messages[i]; return null; };
    const lastAgent = () => { let m = p.messages[p.messages.length - 1]; if (!m || m.who !== "agent") { m = { who: "agent", blocks: [] }; p.messages.push(m); } return m; };
    switch (e.type) {
      case "session": p.sessionId = e.id; break;
      case "you": p.messages.push({ who: "me", text: e.text, toGroup: !!e.toGroup, phone: e.via === "phone", messenger: e.via === "messenger", at: e.at, tokens: 0 }); p.updated = nowHM(); p.resting = false; break;
      case "note": lastAgent().blocks.push({ type: "note", text: e.text }); break;
      case "context": lastAgent().blocks.push({ type: "context", text: e.text }); break;
      case "handoff": p.messages.push({ who: "agent", blocks: [{ type: "handoff", dir: e.dir, other: e.other, text: e.text }] }); break;
      case "message-start": p.messages.push({ who: "agent", blocks: [] }); break;
      case "text": { const m = lastAgent(); const b = m.blocks[m.blocks.length - 1]; if (b && b.type === "text") b.md += e.delta; else m.blocks.push({ type: "text", md: e.delta }); break; }
      case "tool": lastAgent().blocks.push({ type: "tool", summary: e.summary, file: e.file, name: e.name }); break;
      case "permission": {
        const t = e.title ? { title: e.title, plain: e.plain, cmd: e.cmd } : permText(e.tool, e.input || {});
        lastAgent().blocks.push({ type: "permission", id: e.id, level: e.level || "caution", danger: e.level === "danger", reasons: e.reasons || [], canAlways: !!e.canAlways, ...t });
        break;
      }
      case "auto-allowed": lastAgent().blocks.push({ type: "auto", summary: t("{what} → 자동 허용 ({rule}, 이 폴더에서 항상 허용함)", { what: e.title.replace(/해도 될까요\?|도 될까요\?/, ""), rule: e.rule }) }); break;
      case "permission-done": p.messages.forEach((m) => (m.blocks || []).forEach((b) => { if (b.id === e.id) { if (!b.decided) b.decided = e.expired ? "expired" : e.allow ? "allow" : "deny"; b.confirming = false; if (e.via === "phone") b.fromPhone = true; if (e.via === "messenger") b.fromMessenger = true; } })); break;
      case "usage": { const n = (e.input || 0) + (e.output || 0) + (e.cacheWrite || 0); p.tokens += n; const me = lastMe(); if (me) me.tokens = (me.tokens || 0) + n; break; }
      case "status":
        p.status = e.status;
        if (e.status === "error" && e.message) lastAgent().blocks.push({ type: "error", message: e.message });
        if (e.status === "done" || e.status === "waiting") p.updated = nowHM();
        if ((e.status === "done" || e.status === "error") && e.at) { const me = lastMe(); if (me) me.endAt = e.at; }   // 보고서 "걸린 시간"
        break;
    }
  }
  /* 글이 흘러올 때마다 다시 그리면 무거우니 한 화면 틀(frame)에 한 번만 */
  let renderQueued = false;
  function renderSoon() { if (renderQueued) return; renderQueued = true; requestAnimationFrame(() => { renderQueued = false; render(); }); }
  function onServer(d) {
    if (d.t === "snapshot") {
      // 새로 고침했거나 다시 연결됨: 서버에 살아 있는 세션을 창으로 되살린다
      for (const s of d.sessions) {
        let p = findPane(s.paneId);
        if (!p) { p = { id: s.paneId, live: true, agent: s.agent, folder: s.folder, title: s.title || "", group: null, status: "idle", tokens: 0, messages: [], updated: nowHM() }; state.panes.push(p); }
        p.title = s.title || ""; p.opening = false;
        p.messages = []; p.tokens = 0;
        s.log.forEach((e) => applyEvent(p, e));
        p.resting = !s.running;
        if (!s.running && p.status !== "error") p.status = "done";
      }
      openFromHash();
      return render();
    }
    if (d.t === "groups") {
      const first = !layoutLoaded;
      applyServerGroups(d.groups, d.runs);
      // 예전 버전에서 브라우저 설정에 저장해 둔 묶음은 처음 한 번 서버로 옮긴다
      if (first && !d.groups.length && S.layout && (S.layout.groups || []).length) {
        settingsReady.then(() => { applyLayout(); S.layout = { groups: [], pg: {} }; save(); layoutLoaded = true; render(); });
        return render();
      }
      layoutLoaded = true;
      return renderSoon();
    }
    if (d.t === "error") {
      const p = d.paneId && findPane(d.paneId);
      if (p) { p.status = "error"; p.opening = false; p.messages.push({ who: "agent", blocks: [{ type: "error", message: d.message }] }); render(); }
      else toast(d.message);
      return;
    }
    if (d.t === "opened") { const p = findPane(d.paneId); if (p) { p.folder = d.folder; p.opening = false; if (typeof d.title === "string") p.title = d.title; render(); } return; }
    if (d.t === "event") {
      const p = findPane(d.paneId); if (!p) return;
      const before = p.status;
      applyEvent(p, d.e);
      if (d.e.type === "status" && before !== p.status && (p.status === "done" || p.status === "waiting")) notify(p, p.status);
      renderSoon();
    }
  }

  /* ---------- 고르기와 묶기 ---------- */
  function toggleSelect(id) { state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id); render(); }
  function clearSelect() { if (state.selected.size) { state.selected.clear(); render(); } }
  /* 고른 대화를 바로 묶는다: 새 프로젝트가 되고 안 쓴 색이 붙는다. 이름·방식은 프로젝트 설정에서 나중에 */
  function linkSelected() {
    const ps = [...state.selected].map(findPane).filter(Boolean);
    state.selected.clear();
    if (ps.length < 2) { render(); if (ps.length) toast(t("대화를 두 개 이상 골라야 프로젝트가 돼요.")); return; }
    const gids = [...new Set(ps.map((p) => p.group).filter(Boolean))];
    let g, created = false;
    if (gids.length) {
      g = findGroup(gids[0]);
      gids.slice(1).forEach((id) => { state.panes.forEach((q) => { if (q.group === id) q.group = g.id; }); state.groups = state.groups.filter((x) => x.id !== id); });
    } else {
      g = { id: "g" + state.nextId++, name: titleOf(ps[0]).replace(/…$/, ""), way: "split", maker: ps[0].id, auto: true, color: nextColor() };
      state.groups.push(g); created = true;
    }
    ps.forEach((p) => (p.group = g.id));
    go(g.id);
    if (created) toast(t("\"{name}\" 프로젝트를 만들었어요.", { name: g.name }), t("이름 바꾸기"), () => startRename(), t("되돌리기"), () => ungroup(g.id, true));
    else toast(t("{name} 프로젝트에 넣었어요.", { name: g.name }));
  }
  /* 프로젝트에서 빼도 프로젝트는 남는다 (대화가 하나도 없을 때만 없어짐) */
  function leave(p) {
    const g = findGroup(p.group); if (!g) return;
    p.group = null;
    const rest = members(g);
    if (!rest.length) state.groups = state.groups.filter((x) => x !== g);
    else if (g.maker === p.id) g.maker = rest[0].id;
    if (state.view === g.id && !findGroup(g.id)) state.view = "home";
    render();
    toast(t("{name}를 {project} 프로젝트에서 뺐어요.", { name: agent(p.agent).name, project: g.name }));
  }
  function ungroup(gid, quiet) {
    const g = findGroup(gid); if (!g) return;
    const ms = members(g);
    ms.forEach((p) => (p.group = null));
    state.groups = state.groups.filter((x) => x !== g);
    go("home");
    if (quiet) return;
    toast(t("{name} 프로젝트를 해제했어요. 대화 {n}개는 그대로 남아요.", { name: g.name, n: ms.length }), t("되돌리기"), () => {
      ms.forEach((p) => (p.group = g.id)); state.groups.push(g); go(g.id);
    });
  }
  function closePane(p) {
    const idx = state.panes.indexOf(p); state.panes.splice(idx, 1); state.selected.delete(p.id);
    const g = p.group && findGroup(p.group);
    const rest = g ? members(g) : [];
    if (g && !rest.length) state.groups = state.groups.filter((x) => x !== g);
    else if (g && g.maker === p.id) g.maker = rest[0].id;
    render();
    if (p.live) {   // 실제 에이전트는 프로세스가 끝나서 되돌릴 수 없다
      wsSend({ t: "close", paneId: p.id });
      toast(t("{name} 대화를 닫았어요. 폴더 안 파일은 그대로 있어요.", { name: agent(p.agent).name }));
      return;
    }
    toast(t("{name} 대화를 닫았어요.", { name: agent(p.agent).name }), t("되돌리기"), () => {
      state.panes.splice(idx, 0, p);
      if (g && !findGroup(g.id)) state.groups.push(g);
      render();
    });
  }
  const openOf = (p) => (p.group ? p.group : `pane:${p.id}`);

  /* ---------- 이벤트 ---------- */
  /* ⌘(윈도우 Ctrl)를 누른 채 카드·창·목록을 클릭하면 고르고, 손을 떼면 묶인다 */
  const isModKey = (e) => e.key === (isMac ? "Meta" : "Control");
  document.addEventListener("click", (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const target = e.target.closest(".project-box, .pane, .agent-link");
    if (!mod || !target || $("dialog[open]")) return;
    e.preventDefault(); e.stopPropagation();
    state.modPicked = true;
    toggleSelect(target.dataset.id || target.dataset.pane);
  }, true);
  document.addEventListener("keyup", (e) => {
    if (!isModKey(e)) return;
    state.modDown = false; document.body.classList.remove("linking");
    if (state.modPicked) { state.modPicked = false; linkSelected(); } else renderSelBar();
  });
  window.addEventListener("blur", () => { state.modDown = false; document.body.classList.remove("linking"); renderSelBar(); });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".gset")) $$(".gset[open]").forEach((d) => (d.open = false));   // 묶음 설정은 바깥을 누르면 닫힌다
    const actEl = e.target.closest("[data-act]");
    const boxEl = e.target.closest(".project-box");
    if (!actEl) { if (boxEl) go(openOf(findPane(boxEl.dataset.id))); return; }
    const host = actEl.closest(".pane, .project-box");
    const p = host && findPane(host.dataset.id);
    switch (actEl.dataset.act) {
      case "home": go("home"); break;
      case "open": case "open-pane": { const q = p || findPane(actEl.dataset.pane); if (!q) return; go(openOf(q));
        const el = $(`.pane[data-id="${q.id}"]`); if (el) el.scrollIntoView({ block: "nearest", inline: "nearest" }); break; }
      case "open-group": go(actEl.dataset.group); break;
      case "select": toggleSelect(p.id); break;
      case "leave": leave(p); break;
      case "role": swapRole(p); break;
      case "close": closePane(p); break;
      case "max": state.maxId = state.maxId === p.id ? null : p.id; render(); break;
      case "allow": case "deny": case "always": decide(p, actEl.dataset.perm, actEl.dataset.act); break;
      case "msg-allow": case "msg-deny": {
        e.stopPropagation();
        const mp = findPane(actEl.dataset.pane), mb = findPerm(mp, actEl.dataset.perm);
        if (REMOTE && mb?.danger && actEl.dataset.act === "msg-allow") { mb.confirming = true; go(openOf(mp)); break; }   // 휴대폰: 대화를 열어 한 번 더
        decide(mp, actEl.dataset.perm, actEl.dataset.act.slice(4)); break;
      }
      case "allow-sure": decide(p, actEl.dataset.perm, "allow", true); break;
      case "allow-cancel": { const cb = findPerm(p, actEl.dataset.perm); if (cb) cb.confirming = false; render(); break; }
      case "clear-search": $("#search").value = ""; state.query = ""; render(); break;
      case "preview": openPreview(actEl.dataset.file); break;
      case "open-editor": openInEditor(p?.folder); break;
      case "open-file": openInEditor(p?.folder, actEl.dataset.file); break;
      case "open-editor-group": { const g = findGroup(state.view); const ms = members(g); openInEditor((findPane(g.maker) || ms[0])?.folder); break; }
      case "new": openNew(); break;
      case "new-project": openProject(); break;
      case "add-to-project": openNew(null, findGroup(state.view)); break;
      case "pcolor": { const g = findGroup(state.view); g.color = actEl.dataset.color; render(); break; }
      case "settings": openSettings(false); break;
      case "side-pin": toggleSidePin(); break;
      case "way": { const g = findGroup(state.view); g.way = actEl.dataset.way; render(); toast(t("{name}: {way} 방식으로 바꿨어요.", { name: g.name, way: WAY[g.way] })); break; }
      case "ungroup": ungroup(state.view); break;
      case "group-review": wsSend({ t: "group-review", groupId: state.view }); toast(t("Reviewer에게 넘겼어요.")); break;
      case "group-continue": wsSend({ t: "group-continue", groupId: state.view }); toast(t("Handoff를 이어서 해요. 상한은 다시 2번부터 세요.")); break;
      case "rename": startRename(); break;
      case "merge-folder": { const g = findGroup(state.view); const ms = members(g); const to = (findPane(g.maker) || ms[0]).folder;
        ms.forEach((q) => { if (q.folder === to) return; if (q.live) wsSend({ t: "move", paneId: q.id, folder: to }); else q.folder = to; });
        render(); toast(t("모두 {folder} 폴더에서 일해요. 옮긴 대화는 새로 이어 가요.", { folder: base(to) })); break; }
      case "keep-folder": findGroup(state.view).keepFolders = true; render(); toast(t("각자 폴더에서 일하고, 결과만 서로 주고받아요.")); break;
      case "manage-agents": $("dialog[open]")?.close("cancel"); openSettings(true); break;
    }
  });
  document.addEventListener("keydown", (e) => {
    // 카드·소식은 Enter로 연다
    if (e.key === "Enter" && e.target.matches?.(".project-box, .message-box")) { e.preventDefault(); const p = findPane(e.target.dataset.id || e.target.dataset.pane); if (p) go(openOf(p)); }
  });
  document.addEventListener("change", (e) => {
    if (e.target.matches('[data-act="auto"]')) { const g = findGroup(state.view); g.auto = e.target.checked; render(); toast(g.auto ? t("Maker가 끝나면 Reviewer에게 자동으로 넘겨요.") : t("자동으로 넘기지 않아요. '검토 맡기기'로 직접 넘겨요.")); return; }
    if (e.target.matches('[data-act="maker"]')) { const g = findGroup(state.view); g.maker = e.target.value; render(); toast(t("이제 {name}만 파일을 고쳐요.", { name: agent(findPane(g.maker).agent).name })); }
  });
  document.addEventListener("submit", (e) => {
    const f = e.target;
    if (f.matches(".gcompose")) { e.preventDefault(); const inp = $("input", f); const text = inp.value.trim(); if (!text) return; inp.value = ""; sendGroup(findGroup(state.view), text); return; }
    if (!f.matches(".composer")) return;
    e.preventDefault();
    const ta = $("textarea", f); const text = ta.value.trim(); if (!text) return;
    ta.value = ""; send(findPane(f.closest(".pane").dataset.id), text);
  });

  /* 이름 고치기: 제목에서 바로. 프로젝트면 프로젝트 이름, 대화면 대화 이름 (서버에도 저장) */
  const title = $("#work-title");
  function startRename() {
    if (state.view === "home") return;
    $$(".gset[open]").forEach((d) => (d.open = false));
    title.contentEditable = "plaintext-only"; title.focus(); getSelection().selectAllChildren(title);
  }
  const viewName = () => { const g = findGroup(state.view); if (g) return g.name; const p = workPanes()[0]; return p ? titleOf(p) : ""; };
  const withRo = (v) => josa(v, "으로", "로");
  title.addEventListener("blur", () => {
    if (title.contentEditable !== "plaintext-only") return;
    title.contentEditable = "false";
    const v = title.textContent.replace(/\s+/g, " ").trim().slice(0, 60);
    const g = findGroup(state.view);
    if (g && v && v !== g.name) { g.name = v; toast(t("프로젝트 이름을 {name}{ro} 바꿨어요.", { name: v, ro: withRo(v).slice(v.length) })); }
    const p = !g && workPanes()[0];
    if (p && v && v !== titleOf(p)) {
      p.title = v; if (p.live) wsSend({ t: "title", paneId: p.id, title: v });
      toast(t("대화 이름을 {name}{ro} 바꿨어요.", { name: v, ro: withRo(v).slice(v.length) }));
    }
    render();
  });
  title.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); title.blur(); }
    if (e.key === "Escape") { title.textContent = viewName(); title.blur(); }
  });

  /* 찾기: 홈의 카드를 거른다 */
  $("#search").addEventListener("input", (e) => { state.query = e.target.value; if (state.view !== "home") state.view = "home"; render(); });

  document.addEventListener("keydown", (e) => {
    if (e.target.matches?.(".composer textarea") && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.target.form.requestSubmit(); return; }
    if ($("dialog[open]")) return;
    if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#search").focus(); return; }
    if (isModKey(e) && !e.repeat) { state.modDown = true; document.body.classList.add("linking"); renderSelBar(); }
    else if (e.key === "Escape") { state.modPicked = false; $$(".gset[open]").forEach((d) => (d.open = false)); clearSelect(); closeMessages(); }
  });
  $("#sel-group").addEventListener("click", linkSelected);
  $("#sel-clear").addEventListener("click", clearSelect);

  /* 머리줄 버튼 */
  /* 에이전트 소식: 넓은 화면에서는 평소 숨김. 종에 커서를 올리면 오른쪽에서 잠깐 나오고,
     종을 누르면 고정(종이 빨갛게). 좁은 화면에서는 종이 소식판을 열고 닫는다 */
  const bell = $("#bell"), wideNews = () => matchMedia("(min-width: 881px)").matches;
  const newsPinned = () => document.body.classList.contains("news-pinned");
  bell.setAttribute("data-no-i18n", "");   // 제목이 바뀌는 단추라 자동 번역(처음 글 기억) 대신 직접 단다
  function labelBell() {
    bell.title = newsPinned() ? t("에이전트 소식 고정 풀기") : t("에이전트 소식 (누르면 고정)");
    bell.setAttribute("aria-label", t("에이전트 소식 고정"));
  }
  function setNewsPin(on) {
    document.body.classList.toggle("news-pinned", on);
    document.body.classList.remove("news-peek");
    bell.classList.toggle("pinned", on);
    bell.setAttribute("aria-pressed", String(on));
    labelBell();
    try { localStorage.setItem("dure.newsPinned", on ? "1" : "0"); } catch (_) {}
  }
  try { if (localStorage.getItem("dure.newsPinned") === "1") setNewsPin(true); } catch (_) {}
  bell.addEventListener("click", () => {
    if (!wideNews()) { $("#messages").classList.toggle("show"); $("#messages-list .request")?.focus(); return; }
    setNewsPin(!newsPinned());
    if (newsPinned()) $("#messages-list .request")?.focus();
  });
  let peekTimer = 0;
  const peek = (on) => {
    clearTimeout(peekTimer);
    if (on) { if (wideNews() && !newsPinned()) document.body.classList.add("news-peek"); }
    else peekTimer = setTimeout(() => document.body.classList.remove("news-peek"), 250);   // 종에서 소식판으로 옮겨 갈 틈
  };
  for (const el of [bell, $("#messages")]) {
    el.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") peek(true); });
    el.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") peek(false); });
  }
  $("#messages").addEventListener("focusout", (e) => { if (!$("#messages").contains(e.relatedTarget)) peek(false); });
  function openMessages() { $("#messages").classList.add("show"); }
  function closeMessages() { $("#messages").classList.remove("show"); }
  $("#messages-btn").addEventListener("click", openMessages);
  $("#messages-close").addEventListener("click", closeMessages);

  /* 미리보기 */
  function openPreview(file) {
    $("#preview").hidden = false; $("#toggle-preview").setAttribute("aria-pressed", "true");
    $("#preview-title").textContent = file || "index.html";
    $("#preview-frame").srcdoc = M.reportHtml;
    document.body.classList.add("previewing"); fitCols();
  }
  function closePreview() { $("#preview").hidden = true; $("#toggle-preview").setAttribute("aria-pressed", "false"); document.body.classList.remove("previewing"); fitCols(); }
  $("#toggle-preview").hidden = API;   // 실제 결과 미리보기는 아직 없어요. 예시 화면에서만
  $("#toggle-preview").addEventListener("click", () => ($("#preview").hidden ? openPreview() : closePreview()));
  $("#preview-close").addEventListener("click", closePreview);

  /* 로고: 넓은 화면에서는 홈으로, 좁은 화면(왼쪽 목록이 숨은 곳)에서는 목록을 연다 */
  function closeSide() { document.body.classList.remove("side-open"); }
  const wide = () => innerWidth > 520;
  $("#brand").addEventListener("click", () => (wide() ? go("home") : document.body.classList.toggle("side-open")));
  /* 왼쪽 아래 메뉴 버튼: 넓은 화면에서는 펼친 채 고정/접기 (기억), 좁은 화면에서는 목록 닫기 */
  try { if (localStorage.getItem("dure.sidePinned") === "1") document.body.classList.add("side-pinned"); } catch (_) {}
  function toggleSidePin() {
    if (!wide()) return closeSide();
    const on = document.body.classList.toggle("side-pinned");
    try { localStorage.setItem("dure.sidePinned", on ? "1" : "0"); } catch (_) {}
    renderSide(); fitCols();
  }
  document.addEventListener("click", (e) => { $$(".side-add[open]").forEach((d) => { if (!d.contains(e.target) || e.target.closest(".side-add-menu button")) d.open = false; }); });   // 왼쪽 줄 ＋ 고르기 닫기
  document.addEventListener("click", (e) => { $$(".pane-tools[open]").forEach((d) => { if (!d.contains(e.target) || e.target.closest(".pt-menu button")) d.open = false; }); });
  document.addEventListener("click", (e) => { if (document.body.classList.contains("side-open") && !e.target.closest(".app-sidebar") && !e.target.closest("#brand")) closeSide(); });

  /* ---------- 새 대화 · 새 프로젝트 ---------- */
  const dNew = $("#dlg-new"), dProj = $("#dlg-project");
  const addAgentRow = () => `<button type="button" class="agr add-agent-row" data-act="manage-agents"><span class="tile sm add"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></span><span class="nm">${t("새 에이전트 추가")}</span></button>`;
  function fillAgentPicker() {
    const list = agents().filter(canTalk);
    $("#pick-agent").innerHTML = list.map((a, i) =>
      `<label class="agr"><input type="radio" name="agent" value="${a.id}"${i === 0 ? " checked" : ""}>${avatar(a.id, "sm")}<span class="nm">${esc(a.name)}</span></label>`).join("") + addAgentRow();
  }
  /* 고를 수 없는 에이전트를 한 줄로 */
  function othersLine() {
    const keyOnly = agents().filter((a) => a.installed !== false && a.apiOnly && auth(a.id) !== "api").map((a) => a.name);
    const later = agents().filter((a) => a.installed !== false && !canTalk(a) && !keyOnly.includes(a.name)).map((a) => a.name);
    const missing = agents().filter((a) => a.installed === false).map((a) => a.name);
    return [keyOnly.length ? t("{names}는 API 키를 넣어야 써요(설정 → 에이전트).", { names: esc(keyOnly.join(", ")) }) : "", later.length ? t("{names}는 아직 대화로 연결하지 못해요.", { names: esc(later.join(", ")) }) : "", missing.length ? t("설치 안 됨: {names}", { names: esc(missing.join(", ")) }) : ""].filter(Boolean).join(" ");
  }
  /* 작업 폴더: 컴퓨터의 폴더 창(맥 Finder, 윈도우 폴더 찾아보기)을 서버가 띄워 고르게 한다. 두 대화상자가 같이 쓴다 */
  function folderPicker(btn, out, showErr) {
    let picked = null;
    const idle = () => t("내 컴퓨터");
    out.setAttribute("data-no-i18n", "");   // 고른 폴더 경로는 번역하지 않는다 (title도 바뀌니 처음 글 기억을 피함)
    const set = (path) => {
      picked = path;
      out.textContent = path || "";
      out.classList.toggle("empty", !path);
      out.title = path || "";
      btn.innerHTML = ICON.folder + `<span>${idle()}</span>`;
    };
    btn.addEventListener("click", async () => {
      showErr("");
      if (!API) { set(M.existingFolders[0]); return; }   // 서버 없이 열었을 때: 가짜 폴더
      btn.disabled = true;
      try { const r = await api("POST", "/api/folders/pick", {}); if (r.path) set(r.path); }
      catch (err) { showErr(err.message); }
      finally { btn.disabled = false; btn.innerHTML = ICON.folder + `<span>${idle()}</span>`; }
    });
    return { get: () => picked, set };
  }
  const showErrIn = (id) => (msg) => { const el = $(id); el.textContent = msg; el.hidden = !msg; };
  const showNewError = showErrIn("#new-error"), showProjError = showErrIn("#proj-error");
  const newFolder = folderPicker($("#pick-folder"), $("#picked-folder"), showNewError);
  const projFolder = folderPicker($("#proj-pick-folder"), $("#proj-picked"), showProjError);

  /* 대화 하나를 연다 (서버로 켰으면 실제 에이전트, 아니면 예시) */
  function openPaneFor(agentId, folder, group, title) {
    // 실제 대화 id는 새로 고침 뒤에도 겹치지 않게 시간+무작위로
    const id = API ? "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) : "p" + state.nextId++;
    const p = { id, live: API, opening: API, updated: nowHM(), agent: agentId, folder, group, title, status: "idle", tokens: 0,
      messages: API ? [] : [{ who: "agent", blocks: [{ type: "text", md: `**${base(folder)}** 폴더에서 일할 준비가 됐어요. 무엇을 할까요?` }] }] };   // i18n? 예시 에이전트의 첫 말 (대화 내용)
    state.panes.push(p);
    if (API && !wsSend({ t: "open", paneId: id, agent: agentId, folder, title, perm: perm(agentId), auth: auth(agentId), rules: S.rules, visual: S.visual, model: S.model || undefined })) {
      p.status = "error"; p.opening = false; p.messages.push({ who: "agent", blocks: [{ type: "error", message: t("서버와 연결이 끊겨서 대화를 열지 못했어요. 잠시 뒤 다시 해 주세요.") }] });
    }
    return p;
  }

  /* 새 대화. intoGroup: 프로젝트 화면의 '대화 더하기'에서 열면 그 프로젝트와 폴더를 미리 골라 둔다 */
  function openNew(from, intoGroup) {
    fillAgentPicker();
    showNewError("");
    $("#new-title").value = "";
    const live = state.groups.filter((g) => members(g).length);
    $("#join-group").innerHTML = `<option value="">${t("넣지 않음")}</option>` + live.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join("");
    $("#with-set").hidden = !live.length;
    const g = intoGroup || (from && from.group && findGroup(from.group));
    $("#join-group").value = g ? g.id : "";
    const folder = from ? from.folder : g ? (findPane(g.maker) || members(g)[0])?.folder : null;
    newFolder.set(folder || null);
    closeSide(); dNew.showModal();
    $("#new-title").focus();
  }
  $("#open-new").addEventListener("click", () => openNew());
  $("#new-form").addEventListener("submit", (e) => {
    if (e.submitter?.value !== "ok") return;           // 취소는 그냥 닫힌다
    e.preventDefault();
    const fd = new FormData($("#new-form"));
    const agentId = fd.get("agent");
    if (!agentId) return showNewError(t("에이전트를 하나 골라 주세요."));
    const folder = newFolder.get();
    if (!folder) return showNewError(t("일할 폴더를 먼저 골라 주세요."));
    const title = $("#new-title").value.replace(/\s+/g, " ").trim().slice(0, 60);
    const group = $("#join-group").value || null;
    const p = openPaneFor(agentId, folder, group, title);
    dNew.close("ok");
    go(openOf(p));
    toast(group ? t("{project} 프로젝트에 {name} 대화를 더했어요.", { project: findGroup(group).name, name: agent(agentId).name }) : t("{name}와 대화를 시작했어요.", { name: agent(agentId).name }));
    $(`.pane[data-id="${p.id}"] textarea`)?.focus();
  });

  /* 새 프로젝트: 이름·색·폴더·에이전트 여러 개·방식. 고른 수만큼 대화를 한꺼번에 연다 */
  let projPicked = [], projWay = "split", projColor = PROJECT_COLORS[0];
  function renderProjAgents() {
    const list = agents().filter(canTalk);
    $("#proj-agents").innerHTML = list.map((a) => {
      const i = projPicked.indexOf(a.id);
      const role = i < 0 ? "" : projWay === "together" ? '<span class="role-chip static">Together</span>'
        : i === 0 ? '<span class="role-chip maker static">Maker</span>'
        : `<button type="button" class="role-chip" data-proj-maker="${a.id}" title="${t("누르면 이 에이전트가 Maker가 돼요")}">Reviewer</button>`;
      return `<label class="agr"><input type="checkbox" value="${a.id}"${i >= 0 ? " checked" : ""}>${avatar(a.id, "sm")}<span class="nm">${esc(a.name)}</span>${role}</label>`;
    }).join("") + addAgentRow();
    $$("#proj-way button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.way === projWay)));
    $("#proj-colors").setAttribute("aria-label", t("프로젝트 색"));
    $$("#proj-colors .swatch").forEach((b) => { b.setAttribute("aria-pressed", String(b.dataset.color === projColor)); b.setAttribute("aria-label", t("색 {c}", { c: b.dataset.color })); });
    $("#proj-ok").textContent = projPicked.length >= 2 ? t("대화 {n}개로 시작", { n: projPicked.length }) : t("프로젝트 시작");
  }
  $("#proj-colors").setAttribute("data-no-i18n", "");   // 색 이름표는 renderProjAgents가 언어에 맞춰 단다
  $("#proj-colors").innerHTML = PROJECT_COLORS.map((c) => `<button type="button" class="swatch" style="--pc:${c}" data-color="${c}" aria-label="${t("색 {c}", { c })}"></button>`).join("");
  $("#proj-colors").addEventListener("click", (e) => { const b = e.target.closest(".swatch"); if (b) { projColor = b.dataset.color; renderProjAgents(); } });
  $("#proj-way").addEventListener("click", (e) => { const b = e.target.closest("button[data-way]"); if (b) { projWay = b.dataset.way; renderProjAgents(); } });
  $("#proj-agents").addEventListener("change", (e) => {
    const id = e.target.value;
    projPicked = e.target.checked ? [...projPicked.filter((x) => x !== id), id] : projPicked.filter((x) => x !== id);
    showProjError(""); renderProjAgents();
  });
  $("#proj-agents").addEventListener("click", (e) => {
    const b = e.target.closest("[data-proj-maker]"); if (!b) return;
    e.preventDefault();
    projPicked = [b.dataset.projMaker, ...projPicked.filter((x) => x !== b.dataset.projMaker)];
    renderProjAgents();
  });
  function openProject() {
    showProjError("");
    $("#proj-name").value = "";
    projColor = nextColor(); projWay = "split";
    projPicked = agents().filter(canTalk).slice(0, 2).map((a) => a.id);
    projFolder.set(null);
    renderProjAgents();
    closeSide(); dProj.showModal();
    $("#proj-name").focus();
  }
  $("#proj-form").addEventListener("submit", (e) => {
    if (e.submitter?.value !== "ok") return;
    e.preventDefault();
    const name = $("#proj-name").value.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) return showProjError(t("프로젝트 이름을 적어 주세요."));
    const folder = projFolder.get();
    if (!folder) return showProjError(t("일할 폴더를 먼저 골라 주세요."));
    if (projPicked.length < 2) return showProjError(t("같이 일할 에이전트를 두 개 이상 골라 주세요."));
    const g = { id: "g" + state.nextId++, name, way: projWay, auto: true, color: projColor, maker: "" };
    state.groups.push(g);
    const ps = projPicked.map((id) => openPaneFor(id, folder, g.id, ""));
    g.maker = ps[0].id;
    dProj.close("ok");
    go(g.id);
    toast(t("\"{name}\" 프로젝트를 시작했어요. 대화 {n}개가 열렸어요.", { name, n: ps.length }));
    $(`.pane[data-id="${ps[0].id}"] textarea`)?.focus();
  });

  /* 설정 */
  const dSet = $("#dlg-settings");
  const TOKEN_HINT = {
    text: "도표 없이 글로만 설명해요. 토큰이 가장 적어요.",
    diagram: "에이전트는 짧은 설명만 쓰고 그림은 이 화면이 그려요. 토큰이 거의 늘지 않아요.",
    motion: "움직임도 이 화면이 만들어서 토큰은 '도표도 함께'와 같아요."
  };
  /* 에이전트: 대화할 수 있는 것만 줄로. 바꾸기는 누르면 펼쳐진다 */
  function renderAgentList() {
    const opened = new Set($$("#agent-list details[open]").map((d) => d.dataset.agent));
    const keyable = (a) => a.apiOnly && a.installed !== false && (!API || a.talk);   // API 키를 넣으면 쓸 수 있는 것 (Gemini CLI)
    const list = agents().filter((a) => canTalk(a) || keyable(a) || a.custom);
    $("#agent-list").innerHTML = list.map((a) => {
      const pm = PERM_MODES.find((m) => m.id === perm(a.id));
      const ok = canTalk(a) || keyable(a);
      return `<li><details data-agent="${a.id}"${opened.has(a.id) ? " open" : ""}>
        <summary>${avatar(a.id)}<span class="al-name">${esc(a.name)}</span>
          <span class="al-sum">${ok ? `${auth(a.id) === "api" ? "API key" : "Subscription"}, ${pm.name}` : a.installed === false ? t("설치 안 됨") : t("아직 연결 안 됨")}</span></summary>
        <div class="al-auth">
        ${ok ? `<label>${t("로그인")}
          <select data-agent-auth="${a.id}">
            <option value="sub"${auth(a.id) === "sub" ? " selected" : ""}>Subscription</option>
            <option value="api"${auth(a.id) === "api" ? " selected" : ""}>API key</option>
          </select>
        </label>
        ${auth(a.id) === "api" ? `<div class="key-row">
          <input type="password" data-key-input="${a.id}" placeholder="${t("API 키 붙여 넣기")}" aria-label="${t("{name} API 키", { name: esc(a.name) })}" autocomplete="off" spellcheck="false">
          <button type="button" class="btn small" data-key-save="${a.id}">${t("저장")}</button>
          <button type="button" class="btn small link" data-key-del="${a.id}">${t("지우기")}</button>
          <p class="key-state" data-key-state="${a.id}">${t("확인 중…")}</p>
        </div>` : ""}
        <label>${t("물어보는 방식")}
          <select data-agent-perm="${a.id}">
            ${PERM_MODES.map((m) => `<option value="${m.id}"${pm.id === m.id ? " selected" : ""}>${m.name}</option>`).join("")}
          </select>
        </label>
        <p class="al-note${pm.id === "machine" || pm.id === "auto" ? " caution" : ""}">${t(pm.note)}</p>
        ${a.note ? `<p class="al-note caution">${esc(a.note)}</p>` : ""}` : ""}
        <div class="al-row">
          <label class="color-row">${t("색")} <input type="color" value="${color(a.id)}" data-agent-color="${a.id}" aria-label="${t("{name} 색", { name: esc(a.name) })}"></label>
          <span class="hint">${esc(a.link || "")}${a.version ? ", v" + esc(a.version) : ""}</span>
          ${a.custom ? `<button type="button" class="btn small link danger" data-remove-agent="${a.id}">${t("목록에서 빼기")}</button>` : ""}
        </div>
        </div></details></li>`;
    }).join("");
    $("#agent-others").innerHTML = othersLine();
    refreshKeyStates();
  }
  /* API 키: 값은 화면에 다시 보여주지 않고, 키체인에 있는지만 표시한다 */
  async function refreshKeyStates() {
    const ids = $$("[data-key-state]").map((el) => el.dataset.keyState);
    if (!ids.length) return;
    if (!API) { ids.forEach((id) => ($(`[data-key-state="${id}"]`).textContent = t("서버로 켰을 때 저장할 수 있어요."))); return; }
    try {
      const { have } = await api("GET", "/api/secrets?names=" + ids.map((id) => `apikey:${id}`).join(","));
      ids.forEach((id) => {
        const el = $(`[data-key-state="${id}"]`); if (!el) return;
        const on = !!have[`apikey:${id}`];
        el.textContent = on ? (isMac ? t("키체인에 저장돼 있어요.") : t("이 컴퓨터의 안전한 저장소에 저장돼 있어요.")) : t("아직 저장된 키가 없어요.");
        el.classList.toggle("ok", on);
      });
    } catch (e) { ids.forEach((id) => ($(`[data-key-state="${id}"]`).textContent = e.message)); }
  }
  /* 메신저 상태: 서버가 연결 상태만 알려 준다 (토큰·주소는 화면에 다시 오지 않음) */
  let msgState = null, dcBot = { connected: false, webhook: false }, replySt = null, lastNotify = "", pollTimer = 0, guideOn = null;
  const fmtCode = (c) => String(c).replace(/(\d{3})(\d{3})/, "$1 $2");
  async function loadNotify(guilds = false) {
    const st = await api("GET", "/api/notify" + (guilds ? "?guilds=1" : ""));
    msgState = st.channels || {}; dcBot = st.discordBot || { connected: false, webhook: false }; replySt = st.reply;
  }
  /* 다시 읽고, 바뀐 것이 있을 때만 메신저 목록을 다시 그린다 (붙여 넣던 칸이 지워지지 않게) */
  async function refreshNotify() {
    if (!API || REMOTE) return;
    try { await loadNotify(guideOn === "discord-bot" && dcBot.connected && !dcBot.guilds && !dcBot.verified); } catch (_) { return; }
    const sig = JSON.stringify([msgState, dcBot, replySt]);
    if (sig !== lastNotify) { lastNotify = sig; renderChannels(); } else renderReplyOpt();
    poll();
  }
  /* 숫자 확인을 기다리거나 가이드를 따라 하는 동안만 다시 읽는다 */
  function poll() {
    clearTimeout(pollTimer);
    const live = !!(replySt && ((replySt.telegram && replySt.telegram.code) || (replySt.discord && replySt.discord.code)));
    if (dSet.open && (live || guideOn)) pollTimer = setTimeout(refreshNotify, live ? 3000 : 2000);
  }
  /* "메신저에서 답장으로 이어서 하기": 텔레그램은 여기서 내 계정 확인, 디스코드는 디스코드 칸에서 채널 확인 */
  function renderReplyOpt() {
    const box = $("#reply-tg");
    if (!box) return;
    if (!API || REMOTE || !S.notifyReply || !msgState) { box.hidden = true; return; }
    const tg = replySt && replySt.telegram, dc = replySt && replySt.discord, parts = [];
    if (msgState.telegram && tg) {
      if (tg.verified) parts.push(`<p class="ch-ok">${ICON.check}${t("내 텔레그램 계정을 확인했어요. 이 계정의 답장만 받아요.")}</p><button type="button" class="btn small link" data-act="tg-verify">${t("다른 계정으로 바꾸기")}</button>`);
      else if (tg.code) parts.push(`<p>${t("텔레그램에서 내 봇에게 이 숫자를 보내 주세요.")}</p><p class="tg-code num">${esc(fmtCode(tg.code))}</p><p class="hint">${t("5분 안에, 한 번만 쓸 수 있어요. 이 숫자를 보낸 계정의 답장만 받아요.")}</p>`);
      else parts.push(`<p class="hint">${t("어느 텔레그램 계정의 답장을 받을지 확인해야 해요.")}</p><button type="button" class="btn small" data-act="tg-verify">${t("내 계정 확인")}</button>`);
    }
    if (dcBot.connected && dc) parts.push(dc.verified ? `<p class="ch-ok">${ICON.check}${esc(t("디스코드: #{channel}에서 내 계정의 답장만 받아요.", { channel: dcBot.channel || "" }))}</p>`
      : `<p class="hint">${t("디스코드: 위 메신저 목록의 디스코드 칸에서 알림 받을 채널을 확인해 주세요.")}</p>`);
    box.hidden = false;
    box.innerHTML = parts.length ? parts.join("") : `<p class="hint">${t("텔레그램이나 디스코드 봇을 먼저 연결해 주세요.")}</p>`;
  }
  /* "알림에 보고서 링크 붙이기": 휴대폰 연결 주소를 쓰므로 연결이 켜져 있을 때만 */
  async function renderReportOpt() {
    const box = $('[data-set="notifyReport"]'), hint = $("#report-hint");
    if (!box || !hint) return;
    let on = false;
    if (API && !REMOTE) { try { on = !!(await api("GET", "/api/phone")).on; } catch { /* 그대로 끔 */ } }
    box.disabled = !on;
    hint.textContent = on ? t("메신저 알림 맨 아래에 한 줄로 붙어요. 링크는 등록된 휴대폰·태블릿에서만 열려요.") : t("먼저 휴대폰 연결을 켜 주세요. 링크가 휴대폰 연결 주소를 써요.");
  }
  function syncSettingsForm() {
    // 편집기 칸: 둘 이상 찾았을 때만 보인다
    const es = $('[data-set="editor"]');
    if (es) { es.innerHTML = editors.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join(""); es.closest("label").hidden = editors.length < 2; }
    $$("[data-set]", dSet).forEach((el) => { if (el === document.activeElement) return; const k = el.dataset.set; if (el.type === "checkbox") el.checked = !!S[k]; else el.value = S[k] ?? ""; });
    if (es && editor()) es.value = editor().id;
    $('[data-out="size"]').textContent = S.size + "px";
    $('[data-out="leading"]').textContent = Number(S.leading).toFixed(1);
    $("#token-hint").textContent = t(TOKEN_HINT[S.visual]);
    renderAgentList(); renderNotifyPerm(); renderChannels(); renderReportOpt(); renderReplyOpt();
  }
  /* 메신저 알림 목록 */
  const MSG = [
    { id: "telegram", name: "텔레그램", ph: "봇 토큰 (숫자:글자)", guide: ["텔레그램에서 @BotFather에게 /newbot 을 보내 봇을 만들어요.", "받은 토큰을 아래에 붙여 넣어요.", "내 봇에게 아무 말이나 한 번 보낸 뒤 '연결하기'를 눌러요."] },
    { id: "discord", name: "디스코드", ph: "https://discord.com/api/webhooks/…", guide: ["알림 받을 채널의 설정 → 연동 → Webhooks → 새 Webhook을 만들어요.", "'Copy Webhook URL'을 눌러 아래에 붙여 넣어요."] },
    { id: "slack", name: "슬랙", ph: "https://hooks.slack.com/services/…", guide: ["api.slack.com/apps 에서 앱을 만들고 Incoming Webhooks를 켜요.", "알림 받을 채널을 고르고 받은 주소를 아래에 붙여 넣어요."] },
    { id: "kakao", name: "카카오톡", ph: "REST API 키 (32자리)", note: "카톡 '나와의 채팅'에 쌓여서 폰 알림이 안 울릴 수 있어요.",
      guide: ["developers.kakao.com 에서 내 애플리케이션을 만들어요.", () => t("카카오 로그인을 켜고 Redirect URI에 {origin}/oauth/kakao 를 등록, 동의항목 '카카오톡 메시지 전송'을 켜요.", { origin: location.origin }), "REST API 키와, 그 키 수정 화면의 '클라이언트 시크릿 → 카카오 로그인' 코드를 붙여 넣고 '카카오 로그인'을 눌러요.", "\"두레에서 열기\" 단추를 쓰려면 앱 설정 → 플랫폼 → Web 사이트 도메인에 휴대폰 연결 주소(https://….ts.net)를 등록해요."] },
  ];
  const DC_BOT_GUIDE = ["discord.com/developers/applications 에서 New Application으로 앱을 만들어요.", "Bot 메뉴에서 Message Content Intent를 켜고 Reset Token으로 토큰을 복사해요.", "토큰을 아래에 붙여 넣고 '연결하기'를 눌러요. 그다음 봇을 내 서버에 추가하고 알림 받을 채널을 확인해요."];
  let kakaoKey = false;   // REST API 키를 저장했는지 (로그인 버튼을 보일지)
  const guideBtn = (kind, primary = true) => REMOTE ? "" : `<button type="button" class="btn small${primary ? " primary" : ""}" data-guide="${kind}">${t("따라 하며 연결하기")}</button>`;
  const okLine = (html) => `<p class="ch-ok">${ICON.check}${html}</p>`;
  /* 디스코드: 웹후크(알림만) · 봇(답장까지) 두 가지 */
  function dcWayBot(first) {
    return `<div class="ch-way"><div class="ch-way-hd"><b>${t("답장까지 받기 (봇)")}</b>${first ? `<span class="ch-tag">${t("추천")}</span>` : ""}</div>
      <p class="hint">${first ? t("알림에 답장하거나 허용·거부 단추를 눌러 일을 이어서 해요. 약 7분") : t("봇을 추가하면 알림은 봇이 보내고 웹후크는 쉬어요. 봇을 끊으면 다시 웹후크로 보내요.")}</p>
      ${guideBtn("discord-bot")}
      <ol class="ch-guide">${DC_BOT_GUIDE.map((g) => `<li>${esc(t(g))}</li>`).join("")}</ol>
      <div class="key-row"><input type="password" data-dc-bot-input placeholder="${t("봇 토큰")}" aria-label="${t("디스코드 봇 토큰")}" autocomplete="off" spellcheck="false">
      <button type="button" class="btn small" data-dc-bot-save>${t("연결하기")}</button></div></div>`;
  }
  function discordHtml(c) {
    const dc = (replySt && replySt.discord) || {};
    if (!dcBot.connected) {
      if (dcBot.webhook) return `${okLine(t("웹후크로 알림만 받는 중이에요."))}<div class="share-row">
        <button type="button" class="btn small" data-ch-test="discord">${t("시험으로 보내기")}</button>
        <button type="button" class="btn small link danger" data-ch-off="discord">${t("연결 끊기")}</button></div>${dcWayBot(false)}`;
      return `${dcWayBot(true)}<div class="ch-way"><div class="ch-way-hd"><b>${t("알림만 받기 (웹후크)")}</b></div><p class="hint">${t("채널에 알림만 와요. 약 3분")}</p>
        ${guideBtn("discord-hook", false)}
        <ol class="ch-guide">${c.guide.map((g) => `<li>${esc(t(g))}</li>`).join("")}</ol>
        <div class="key-row"><input type="password" data-ch-input="discord" placeholder="${esc(t(c.ph))}" aria-label="${t("{name} Webhook URL", { name: t(c.name) })}" autocomplete="off" spellcheck="false">
        <button type="button" class="btn small" data-ch-save="discord">${t("연결하기")}</button></div></div>`;
    }
    const rows = [okLine(esc(t("봇 {name}", { name: dcBot.name || "" })))];
    if (dcBot.verified) rows.push(okLine(esc(t("알림 채널 #{channel}", { channel: dcBot.channel || "" }))), okLine(t("내 계정 확인됨")));
    else rows.push(`<p>${t("1. 봇을 알림 받을 서버에 추가해요.")}</p><a class="btn small" data-dc-invite href="${esc(dcBot.invite || "")}" target="_blank" rel="noopener noreferrer">${t("내 서버에 봇 추가")} ↗</a>`);
    if (dc.code) rows.push(`<div class="dc-code" data-dc-code><p>${dcBot.verified ? "" : "2. "}${t("알림 받을 채널에 이 숫자를 보내 주세요.")}</p><p class="tg-code num">${esc(fmtCode(dc.code))}</p><p class="hint">${t("5분 안에, 한 번만 쓸 수 있어요. 숫자를 보낸 계정과 그 채널을 기억해요.")}</p></div>`);
    else if (!dcBot.verified) rows.push(`<div class="dc-code" data-dc-code><p>${t("2. 알림 받을 채널을 확인해요.")}</p><button type="button" class="btn small" data-act="dc-verify">${t("채널 확인")}</button></div>`);
    if (dc.error) rows.push(`<p class="hint ch-err">${esc(dc.error)}</p>`);
    if (!dcBot.verified && dcBot.webhook) rows.push(`<p class="hint">${t("채널을 확인하기 전까지는 웹후크로 알림을 보내요.")}</p>`);
    rows.push(`<div class="share-row">${dcBot.verified ? `<button type="button" class="btn small" data-ch-test="discord">${t("시험으로 보내기")}</button>
      <button type="button" class="btn small link" data-act="dc-verify">${t("다른 채널로 바꾸기")}</button>` : ""}
      <button type="button" class="btn small link danger" data-dc-bot-off>${t("봇 연결 끊기")}</button></div>`);
    if (dcBot.verified && dcBot.webhook) rows.push(`<p class="hint">${t("웹후크는 쉬는 중이에요. 봇을 끊으면 다시 웹후크로 보내요.")} <button type="button" class="btn small link danger" data-ch-off="discord">${t("웹후크 끊기")}</button></p>`);
    if (dcBot.verified && !S.notifyReply) rows.push(`<p class="hint">${t("알림에 답장하려면 아래 '메신저에서 답장으로 이어서 하기'를 켜 주세요.")}</p>`);
    return rows.join("");
  }
  async function renderChannels() {
    const ul = $("#channel-list");
    if (API && !REMOTE && !msgState) {   // 휴대폰에서는 메신저 설정을 묻지 않는다 (서버도 막음)
      try { await loadNotify(); lastNotify = JSON.stringify([msgState, dcBot, replySt]); } catch (_) { msgState = {}; }
      try { kakaoKey = !!(await api("GET", "/api/secrets?names=msg:kakao-key")).have["msg:kakao-key"]; } catch (_) {}
      poll();
    }
    const opened = new Set($$("#channel-list details[open]").map((d) => d.dataset.ch));
    ul.innerHTML = MSG.map((c) => {
      const on = !!(msgState && msgState[c.id]);
      const pending = c.id === "discord" && !on && dcBot.connected;
      return `<li><details data-ch="${c.id}"${opened.has(c.id) ? " open" : ""}>
        <summary><strong>${t(c.name)}</strong><span class="ch-state${on ? " on" : ""}">${on ? t("연결됨") : pending ? t("채널 확인 필요") : t("연결 안 됨")}</span></summary>
        <div class="ch-body">
          ${!API ? `<p class="hint">${t("서버로 켰을 때 연결할 수 있어요.")}</p>` : c.id === "discord" ? discordHtml(c) : on ? `<div class="share-row">
            <button type="button" class="btn small" data-ch-test="${c.id}">${t("시험으로 보내기")}</button>
            <button type="button" class="btn small link danger" data-ch-off="${c.id}">${t("연결 끊기")}</button></div>` : `
            ${c.id === "telegram" ? guideBtn("telegram") : ""}
            <ol class="ch-guide">${c.guide.map((g) => `<li>${esc(typeof g === "function" ? g() : t(g))}</li>`).join("")}</ol>
            ${c.note ? `<p class="hint">${esc(t(c.note))}</p>` : ""}
            <div class="key-row"><input type="password" data-ch-input="${c.id}" placeholder="${esc(t(c.ph))}" aria-label="${c.id === "telegram" ? t("{name} 봇 토큰", { name: t(c.name) }) : c.id === "kakao" ? t("{name} REST API 키", { name: t(c.name) }) : t("{name} Webhook URL", { name: t(c.name) })}" autocomplete="off" spellcheck="false">
            ${c.id === "kakao" ? "" : `<button type="button" class="btn small" data-ch-save="${c.id}">${t("연결하기")}</button>`}</div>
            ${c.id === "kakao" ? `<div class="key-row"><input type="password" data-ch-secret="kakao" placeholder="${t("클라이언트 시크릿 (꺼 두었으면 비워요)")}" aria-label="${t("카카오 클라이언트 시크릿")}" autocomplete="off" spellcheck="false">
            <button type="button" class="btn small" data-ch-save="kakao">${t("키 저장")}</button></div>` : ""}
            ${c.id === "kakao" && kakaoKey ? `<button type="button" class="btn small primary" data-ch-login="kakao">${t("카카오 로그인")}</button><p class="hint">${t("로그인 창에서 동의한 뒤 이 화면으로 돌아오면 연결돼요.")}</p>` : ""}`}
        </div></details></li>`;
    }).join("");
    renderReplyOpt();
  }
  /* 디스코드: 알림 받을 채널 확인 숫자. 봇은 답장을 받으려고 추가하는 것이라 답장 기능도 켠다 */
  async function dcVerify() {
    try { await api("POST", "/api/notify/discord/verify"); } catch (err) { toast(err.message); return; }
    if (!S.notifyReply) { S.notifyReply = true; save(); syncSettingsForm(); toast(t("'메신저에서 답장으로 이어서 하기'를 켰어요.")); }
    await refreshNotify();
  }
  $("#channel-list").addEventListener("click", async (e) => {
    const gd = e.target.closest("[data-guide]");
    if (gd) { startGuide(gd.dataset.guide); return; }
    if (e.target.closest('[data-act="dc-verify"]')) { e.stopPropagation(); await dcVerify(); return; }
    const dbs = e.target.closest("[data-dc-bot-save], [data-dc-bot-off]");
    if (dbs) {
      dbs.disabled = true;
      try {
        if (dbs.hasAttribute("data-dc-bot-save")) {
          const input = $("[data-dc-bot-input]");
          const value = input.value.trim(); input.value = "";   // 화면에 남기지 않는다
          if (!value) { toast(t("값을 붙여 넣어 주세요.")); return; }
          await api("PUT", "/api/notify/discord-bot", { value });
          toast(t("디스코드 봇을 연결했어요. 이제 봇을 내 서버에 추가해 주세요."));
        } else { await api("DELETE", "/api/notify/discord-bot"); toast(t("디스코드 봇 연결을 끊었어요.")); }
      } catch (err) { toast(err.message); }
      finally { dbs.disabled = false; lastNotify = ""; await refreshNotify(); }
      return;
    }
    const login = e.target.closest("[data-ch-login]");
    if (login) {
      try { const { url } = await api("GET", "/api/notify/kakao/login"); window.open(url, "_blank", "noopener"); toast(t("카카오 로그인 창을 열었어요. 동의한 뒤 돌아오세요.")); }
      catch (err) { toast(err.message); }
      return;
    }
    const btn = e.target.closest("[data-ch-save], [data-ch-test], [data-ch-off]");
    if (!btn) return;
    const id = btn.dataset.chSave || btn.dataset.chTest || btn.dataset.chOff;
    const name = MSG.find((c) => c.id === id).name;
    btn.disabled = true;
    try {
      if (btn.dataset.chSave) {
        const input = $(`[data-ch-input="${id}"]`);
        if (!input.value.trim()) { toast(t("값을 붙여 넣어 주세요.")); return; }
        const sec = $(`[data-ch-secret="${id}"]`);
        const value = input.value.trim(), secret = sec ? sec.value.trim() : ""; input.value = ""; if (sec) sec.value = "";   // 화면에 남기지 않는다
        await api("PUT", `/api/notify/${id}`, secret ? { value, secret } : { value });
        if (id === "kakao") { kakaoKey = true; toast((isMac ? t("키를 키체인에 저장했어요. 이제 '카카오 로그인'을 눌러 주세요.") : t("키를 안전한 저장소에 저장했어요. 이제 '카카오 로그인'을 눌러 주세요."))); }
        else toast(t("{name}{eul} 연결했어요. '시험으로 보내기'로 확인해 보세요.", { name: t(name), eul: josa(name, "을", "를").slice(name.length) }));
      } else if (btn.dataset.chTest) { await api("POST", `/api/notify/${id}/test`); toast(t("{name}로 시험 알림을 보냈어요.", { name: t(name) })); }
      else { await api("DELETE", `/api/notify/${id}`); if (id === "kakao") kakaoKey = false; toast(t("{name} 연결을 끊었어요.", { name: t(name) })); }
    } catch (err) { toast(err.message); }
    finally { btn.disabled = false; lastNotify = ""; await refreshNotify(); }
  });
  // 카카오 로그인 창에서 돌아오면 연결 상태를 다시 읽는다
  window.addEventListener("focus", () => { if (dSet.open) refreshNotify(); });
  function renderNotifyPerm() {
    const np = "Notification" in window ? Notification.permission : "unsupported";
    $("#notify-perm").textContent = t({ granted: "다른 프로그램을 쓸 때도 알려 드려요.", denied: "브라우저에서 막혀 있어요. 주소창 왼쪽 자물쇠에서 알림을 허용해 주세요.", default: "", unsupported: "이 브라우저는 화면 밖 알림을 지원하지 않아요." }[np]);
    $("#ask-notify").hidden = np !== "default";
  }
  dSet.addEventListener("input", (e) => {
    const el = e.target;
    if (el.dataset.agentColor) { S.agentColors[el.dataset.agentColor] = el.value; save(); render(); return; }
    if (el.dataset.agentAuth) { S.agentAuth[el.dataset.agentAuth] = el.value; save(); renderAgentList(); return; }
    if (el.dataset.agentPerm) { S.agentPerm[el.dataset.agentPerm] = el.value; save(); renderAgentList(); render(); return; }
    const k = el.dataset.set; if (!k) return;
    S[k] = el.type === "checkbox" ? el.checked : el.type === "range" ? Number(el.value) : el.value;
    applySettings(); save(); syncSettingsForm();
    if (["visual", "reduceMotion", "lang", "editor"].includes(k)) render();
  });
  $("#ask-notify").addEventListener("click", async () => { try { await Notification.requestPermission(); } catch (_) {} renderNotifyPerm(); });
  dSet.addEventListener("click", async (e) => {
    if (e.target.closest('[data-act="tg-verify"]')) { try { await api("POST", "/api/notify/telegram/verify"); } catch (err) { toast(err.message); } await refreshNotify(); return; }
    const ks = e.target.closest("[data-key-save]"), kd = e.target.closest("[data-key-del]");
    if (ks || kd) {
      if (!API) return toast(t("서버로 켰을 때 저장할 수 있어요. ./run.sh 로 켜 주세요."));
      const id = (ks || kd).dataset.keySave || (ks || kd).dataset.keyDel;
      try {
        if (ks) {
          const input = $(`[data-key-input="${id}"]`);
          if (!input.value.trim()) return toast(t("API 키를 붙여 넣어 주세요."));
          await api("PUT", `/api/secrets/apikey:${id}`, { value: input.value.trim() });
          input.value = "";   // 화면에 남기지 않는다
          toast((isMac ? t("키체인에 저장했어요. 새로 여는 작업 창부터 이 키를 써요.") : t("안전한 저장소에 저장했어요. 새로 여는 작업 창부터 이 키를 써요.")));
        } else { await api("DELETE", `/api/secrets/apikey:${id}`); toast(t("키를 지웠어요.")); }
      } catch (err) { toast(err.message); }
      return refreshKeyStates();
    }
    const rm = e.target.closest("[data-remove-agent]"); if (!rm) return;
    const id = rm.dataset.removeAgent;
    if (state.panes.some((p) => p.agent === id)) return toast(t("이 에이전트의 작업 창을 먼저 닫아 주세요."));
    if (API) {
      api("DELETE", `/api/agents/${encodeURIComponent(id)}`).then((r) => { serverAgents = r.agents; renderAgentList(); toast(t("목록에서 뺐어요.")); }).catch((err) => toast(err.message));
    } else { S.customAgents = S.customAgents.filter((a) => a.id !== id); save(); renderAgentList(); }
  });
  /* 직접 추가: 서버가 명령 이름을 검사하고, 이 컴퓨터에 있는지 바로 찾아본다 */
  $("#aa-add").addEventListener("click", async () => {
    const name = $("#aa-name").value.trim(), cmd = $("#aa-cmd").value.trim();
    if (!name || !cmd) return toast(t("이름과 실행 명령을 모두 적어 주세요."));
    const color = hslHex(Math.floor(Math.random() * 360), 45, 42);
    const link = $("#aa-link").value;
    if (API) {
      try {
        const r = await api("POST", "/api/agents", { name, cmd, link, color });
        serverAgents = r.agents;
        const eul = josa(name, "을", "를").slice(name.length);
        toast(r.agent.installed ? (r.agent.version ? t("{name}{eul} 추가했어요. 이 컴퓨터에서 찾았어요 (v{version}).", { name, eul, version: r.agent.version }) : t("{name}{eul} 추가했어요. 이 컴퓨터에서 찾았어요.", { name, eul })) : t("{name}{eul} 추가했지만 이 컴퓨터에서 \"{cmd}\" 명령을 찾지 못했어요. 설치한 뒤 \"다시 찾기\"를 누르세요.", { name, eul, cmd }));
      } catch (err) { return toast(err.message); }
    } else {
      S.customAgents.push({ id: "c-" + cmd.replace(/\W+/g, "") + "-" + Date.now().toString(36), name, cmd, link, color, installed: true, custom: true });
      save(); toast(t("{name}{eul} 추가했어요. 새 작업 창에서 고를 수 있어요.", { name, eul: josa(name, "을", "를").slice(name.length) }));
    }
    renderAgentList();
    $("#aa-name").value = ""; $("#aa-cmd").value = "";
  });
  $("#agents-refresh").addEventListener("click", async () => {
    if (!API) return toast(t("서버 없이 열어서 찾을 수 없어요. ./run.sh 로 켜 주세요."));
    await loadAgents(true); renderAgentList(); render();
    const n = agents().filter((a) => a.installed).length;
    toast(t("다시 찾았어요. 이 컴퓨터에 있는 에이전트 {n}개.", { n }));
  });
  function hslHex(h, s, l) {
    s /= 100; l /= 100;
    const f = (n) => { const k = (n + h / 30) % 12; const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(c * 255).toString(16).padStart(2, "0"); };
    return `#${f(0)}${f(8)}${f(4)}`;
  }
  /* 이 폴더에서 항상 허용한 일 */
  async function renderAllow() {
    const ul = $("#allow-list");
    if (!API) { ul.innerHTML = `<li class="none">${t("서버로 켰을 때 보여요.")}</li>`; return; }
    try {
      const { rules } = await api("GET", "/api/allow");
      $("#allow-count").textContent = rules.length ? String(rules.length) : "";
      ul.innerHTML = rules.length ? rules.map((r) => `<li><div><strong>${esc(r.label)}</strong><span class="hint">${esc(base(r.folder))}</span></div>
        <button type="button" class="btn small" data-allow-del="${esc(r.id)}">${t("지우기")}</button></li>`).join("") : `<li class="none">${t("아직 없어요.")}</li>`;
    } catch (e) { ul.innerHTML = `<li class="none">${esc(e.message)}</li>`; }
  }
  $("#allow-list").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-allow-del]"); if (!b) return;
    try { await api("DELETE", `/api/allow/${b.dataset.allowDel}`); toast(t("지웠어요. 다음부터 다시 물어볼게요.")); renderAllow(); } catch (err) { toast(err.message); }
  });

  function showTab(name) {
    $$(".set-tabs [data-tab]", dSet).forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
    $$(".set-pane", dSet).forEach((p) => (p.hidden = p.dataset.pane !== name));
  }
  $(".set-tabs", dSet).addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) { showTab(b.dataset.tab); if (b.dataset.tab === "phone") renderPhone(); } });
  function openSettings(toAgents) {
    syncSettingsForm(); renderAllow(); closeSide();
    showTab(toAgents ? "agents" : "screen");
    dSet.showModal();
    $('.set-tabs [aria-selected="true"]', dSet).focus();
  }
  $("#open-settings").addEventListener("click", () => openSettings(false));
  $("#export-theme").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ app: "두레", version: 4, settings: S }, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "theme.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(t("theme.json으로 저장했어요."));
  });
  $("#import-theme").addEventListener("change", (e) => {
    const file = e.target.files[0]; if (!file) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const data = JSON.parse(r.result).settings || {};
        for (const k of Object.keys(DEFAULTS)) {
          if (!(k in data)) continue;
          const want = DEFAULTS[k], got = data[k];
          if (Array.isArray(want) ? Array.isArray(got) : typeof got === typeof want && got !== null) S[k] = got;
        }
        applySettings(); save(); syncSettingsForm(); render(); toast(t("설정 파일을 불러왔어요."));
      } catch (_) { toast(t("설정 파일을 읽지 못했어요. theme.json 파일이 맞는지 확인해 주세요.")); }
      e.target.value = "";
    };
    r.readAsText(file);
  });
  $("#reset-theme").addEventListener("click", () => { S = structuredClone(DEFAULTS); applySettings(); save(); syncSettingsForm(); render(); toast(t("처음 설정으로 돌렸어요.")); });

  /* 알림 */
  let toastTimer;
  function toast(msg, actLabel, act, act2Label, act2) {
    const el = $("#toast");
    // 대화상자가 열려 있으면 그 안에 띄운다 (대화상자는 맨 위 층이라 밖의 알림이 가려짐)
    const host = $("dialog[open]") || document.body;
    if (el.parentElement !== host) host.appendChild(el);
    const acts = [[actLabel, act], [act2Label, act2]].filter(([l]) => l);
    el.innerHTML = `<span>${esc(msg)}</span>${acts.map(([l], i) => `<button type="button" class="btn link" data-i="${i}">${esc(l)}</button>`).join("")}`;
    $$("button", el).forEach((b) => (b.onclick = () => { acts[+b.dataset.i][1](); el.classList.remove("show"); }));
    el.classList.add("show"); clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 4500);
  }

  /* ---------- 휴대폰 연결 ---------- */
  // 휴대폰 쪽: 홈 화면 앱(서비스 워커)과 잠금 화면 알림
  async function setupPhone() {
    if (!("serviceWorker" in navigator)) return;
    let reg; try { reg = await navigator.serviceWorker.register("/sw.js"); } catch (_) { return; }
    const bar = $("#push-bar");
    if (!bar || !("PushManager" in window) || !("Notification" in window)) return;
    let me; try { me = await api("GET", "/api/phone/me"); } catch (_) { return; }
    const show = () => { bar.hidden = Notification.permission === "denied" || (me.push && Notification.permission === "granted"); };
    show();
    bar.querySelector("button").addEventListener("click", async () => {
      try {
        if (await Notification.requestPermission() !== "granted") { show(); return toast(t("알림이 꺼져 있어요. 휴대폰 설정에서 켤 수 있어요.")); }
        const key = Uint8Array.from(atob(me.vapidKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        await api("POST", "/api/phone/push", { subscription: sub.toJSON() });
        me.push = true; show(); toast(t("확인이 필요하면 이 휴대폰에 알려 드릴게요."));
      } catch (e) { toast(t("알림을 켜지 못했어요. 홈 화면에 추가한 두레에서 다시 눌러 주세요.")); }
    });
  }

  // 컴퓨터 쪽: 설정 → 휴대폰
  let phoneTimer = null;
  const phoneSec = $("#phone-sec");
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? t("방금") : m < 60 ? t("{n}분 전", { n: m }) : m < 1440 ? t("{n}시간 전", { n: Math.round(m / 60) }) : t("{n}일 전", { n: Math.round(m / 1440) }); };
  const day = (ms) => { const d = new Date(ms); return DureI18n.lang === "ko" ? `${d.getMonth() + 1}월 ${d.getDate()}일` : d.toLocaleDateString(DureI18n.locale, { month: "long", day: "numeric" }); };
  let phonePair = null;   // { url, expires } 띄운 QR
  let phoneWant = false;  // 켜자마자 QR을 띄우려 했지만 인증서를 기다리는 중
  async function renderPhone() {
    if (!phoneSec) return;
    clearTimeout(phoneTimer);
    if (!API) { phoneSec.innerHTML = `<p class="hint">${t("두레를 켜서 열면 쓸 수 있어요.")}</p>`; return; }
    let st; try { st = await api("GET", "/api/phone"); } catch (e) { phoneSec.innerHTML = `<p class="hint">${esc(e.message)}</p>`; return; }
    if (!st.on) phoneWant = false;
    else if (st.cert === "ready" && phoneWant && st.pairing.state === "none") {   // 인증서가 준비되면 그때 QR
      phoneWant = false;
      try { await phoneStartPair(); st = await api("GET", "/api/phone"); } catch (e) { toast(e.message); }
    }
    const ts = st.tailscale;
    const check = (ok, text, help) => `<li class="ph-check ${ok ? "on" : ""}"><span class="ph-dot" aria-hidden="true">${ok ? "✓" : "!"}</span><span><b>${text}</b>${!ok && help ? `<small>${help}</small>` : ""}</span></li>`;
    const ready = ts.installed && ts.running && ts.https;
    const toggle = `<label class="check ph-toggle"><input type="checkbox" id="phone-on" ${st.on ? "checked" : ""} ${!ready && !st.on ? "disabled" : ""}> ${t("휴대폰 연결")}</label>`;
    let html = toggle;
    if (!st.on) {
      html += `<p class="hint">${t("켜면 내 Tailscale 네트워크 안의 휴대폰에서만 두레를 볼 수 있어요. 휴대폰에서는 대화 보기, 권한 허용·거부, 짧은 부탁만 돼요.")}</p>
        <p class="sub-h">${t("준비")}</p><ul class="ph-checks">
        ${check(ts.installed, t("Tailscale 앱이 있어요"), t("tailscale.com에서 Tailscale을 받아 설치해 주세요. 휴대폰에도 Tailscale 앱을 깔아요."))}
        ${ts.installed ? check(ts.running, t("Tailscale이 켜져 있고 로그인돼 있어요"), t("메뉴 막대의 Tailscale 아이콘에서 Tailscale을 켜고 로그인해 주세요. 휴대폰도 같은 계정으로 로그인해요.")) : ""}
        ${ts.running ? check(ts.https, t("HTTPS 인증서가 켜져 있어요"), t("Tailscale 관리 화면 → DNS에서 HTTPS 인증서를 켜 주세요. 한 번만 하면 돼요.")) : ""}
        </ul>${ready ? "" : `<button type="button" class="btn small" data-ph="recheck">${t("다시 확인")}</button>`}`;
    } else {
      const pr = st.pairing;
      if (st.cert === "checking") html += `<div class="ph-wait" role="status"><span class="ph-spin" aria-hidden="true"></span>
          <span><b>${t("보안 인증서 준비 중…")}</b><small>${t("처음 한 번만 30초쯤 걸려요. 준비되면 QR이 나와요.")}</small></span></div>`;
      else if (st.cert === "failed") html += `<ul class="ph-checks">${check(false, t("보안 인증서를 아직 받지 못했어요"), t("인터넷 연결과, Tailscale 관리 화면 → DNS의 HTTPS 인증서가 켜져 있는지 확인해 주세요."))}</ul>
          <div class="share-row"><button type="button" class="btn small" data-ph="cert">${t("다시 시도")}</button></div>`;
      else if (pr.state === "check") html += `<div class="ph-confirm" role="alertdialog" aria-labelledby="ph-c-t">
          <p class="sub-h" id="ph-c-t" style="margin-top:0">${t("휴대폰에 이 숫자가 보이나요?")}</p>
          <p class="ph-code num">${esc(pr.code.slice(0, 3))} ${esc(pr.code.slice(3))}</p>
          <p class="hint">${t("같으면 \"맞아요\"를 눌러 주세요. 다르면 다른 사람이 들어오려는 것일 수 있어요.")}</p>
          <div class="perm-btns"><button type="button" class="btn primary" data-ph="yes">${t("맞아요")}</button><button type="button" class="btn" data-ph="no">${t("아니에요")}</button></div></div>`;
      else if (pr.state === "waiting" && phonePair) {
        const left = Math.max(0, pr.expires - Date.now()), mm = Math.floor(left / 60000), ss = String(Math.floor(left / 1000) % 60).padStart(2, "0");
        html += `<div class="ph-qrbox">${window.DureQR ? window.DureQR.svg(phonePair.url, t("휴대폰 페어링 QR")) : ""}<div>
          <p class="sub-h" style="margin-top:0">${t("휴대폰 카메라로 찍어 주세요")}</p>
          <p class="hint">${t("휴대폰에서 Tailscale이 켜져 있어야 열려요.")}<br>${t("이 그림은 {time} 뒤에 바뀌고, 한 번만 쓸 수 있어요.", { time: `<b class="num">${mm}:${ss}</b>` })}</p>
          <button type="button" class="btn small link" data-ph="cancel">${t("그만두기")}</button></div></div>
          <details class="ph-note" open><summary>${t("주소가 공개되나요?")}</summary>
          <p>${t("인증서를 만들 때 휴대폰 주소의 이름({name})이 인증서 공개 기록에 남아요. 집이나 회사의 IP 주소는 드러나지 않아요.", { name: `<span class="ph-addr">….ts.net</span>` })}</p>
          <p>${t("이 주소는 내 Tailscale 네트워크 안의 기기에서만 열려요. 이름을 알아도 바깥에서는 들어올 수 없어요.")}</p></details>`;
      } else html += `<p class="hint">${t("휴대폰 주소")}: <span class="ph-addr">${esc(st.address)}</span></p>`;
      html += `<p class="sub-h">${t("등록된 휴대폰")}</p>`;
      html += st.devices.length ? `<ul class="channel-list ph-devices">${st.devices.map((d) => `<li><div class="ph-dev"><span><b>${esc(d.name)}</b>
          <small>${t("{date} 등록, {ago} 사용", { date: day(d.created), ago: ago(d.lastSeen) })}${d.push ? `, ${t("알림 받음")}` : ""}</small>
          ${d.lastAction ? `<small>${t("마지막: {what}", { what: esc(d.lastAction) })}</small>` : `<small>${t("30일 동안 안 쓰면 저절로 끊겨요")}</small>`}</span>
          <button type="button" class="btn small link danger" data-ph-del="${esc(d.id)}">${t("끊기")}</button></div></li>`).join("")}</ul>`
        : `<p class="hint">${t("아직 없어요.")}</p>`;
      html += `<div class="share-row">${pr.state === "none" && st.cert === "ready" ? `<button type="button" class="btn small" data-ph="pair">${t("휴대폰 추가")}</button>` : ""}${st.devices.length ? `<button type="button" class="btn small link danger" data-ph="all">${t("모두 끊기")}</button>` : ""}</div>`;
      if (pr.state === "none") phonePair = null;
    }
    phoneSec.innerHTML = html;
    // QR을 띄우는 동안·숫자를 기다리는 동안은 2초마다 다시 본다
    if (st.on && (st.pairing.state !== "none" || st.cert === "checking") && dSet.open) phoneTimer = setTimeout(renderPhone, 2000);
  }
  phoneSec?.addEventListener("change", async (e) => {
    if (e.target.id !== "phone-on") return;
    e.target.disabled = true;
    try { await api("POST", e.target.checked ? "/api/phone/on" : "/api/phone/off"); phoneWant = e.target.checked; }
    catch (err) { toast(err.message); }
    renderPhone();
  });
  async function phoneStartPair() { phonePair = await api("POST", "/api/phone/pair"); }
  phoneSec?.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-ph],[data-ph-del]"); if (!b) return;
    try {
      const a = b.dataset.ph;
      if (a === "pair") await phoneStartPair();
      else if (a === "cert") await api("POST", "/api/phone/cert");
      else if (a === "cancel") { await api("DELETE", "/api/phone/pair"); phonePair = null; }
      else if (a === "yes" || a === "no") { await api("POST", "/api/phone/answer", { ok: a === "yes" }); phonePair = null; if (a === "yes") toast(t("휴대폰을 등록했어요.")); }
      else if (a === "all") await api("DELETE", "/api/phone/devices");
      else if (b.dataset.phDel) await api("DELETE", `/api/phone/devices/${b.dataset.phDel}`);
    } catch (err) { toast(err.message); }
    renderPhone();
  });

  /* 시작 */
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applySettings);
  applySettings(); render();
  // 서버로 켰으면 실제로 설치된 에이전트를 받아 다시 그린다
  if (API) {
    // 서버에 저장된 설정을 먼저 받는다 (다른 브라우저에서 바꾼 것도 따라온다)
    settingsReadyDone(api("GET", "/api/settings").then(({ settings }) => {
      for (const k of Object.keys(DEFAULTS)) if (k in settings && k !== "model") S[k] = settings[k];
      try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (_) {}
      applySettings(); render();
    }).catch(() => {}));
    const agentsLoaded = loadAgents().then(render); loadEditors().then(render); connect();
    // 처음 쓰는 사람에게만 한 번: 설정과 에이전트를 받고, 지난 대화가 돌아올 틈을 준 뒤 아무 대화도 없을 때
    if (!REMOTE) Promise.all([settingsReady, agentsLoaded]).then(() => setTimeout(async () => {
      if (state.panes.length) return;
      if (!S.setupDone && await startSetup(true)) return;   // 준비된 AI가 없으면 시작 도우미부터 (끝나면 사용 안내로 이어짐)
      if (!S.tourDone) startTour();
    }, 1200));
    if (REMOTE) setupPhone();
  }

  /* 메신저 연결 가이드: 사용 안내와 같은 카드로 한 단계씩. 바깥 앱에서 할 일은 가운데 카드, 두레 안에서 할 일은 그 칸을 짚는다 */
  function startGuide(kind) {
    if (!window.DureTour || !API || REMOTE) return;
    const d = $(`#channel-list details[data-ch="${kind === "telegram" ? "telegram" : "discord"}"]`); if (d) d.open = true;
    guideOn = kind;
    const ext = (href, label) => `<a class="tour__ext" href="${href}" target="_blank" rel="noopener noreferrer">↗ ${label}</a>`;
    const p = (x) => `<p>${x}</p>`, tip = (x) => `<p class="tour__tip">${x}</p>`, ol = (xs) => `<ol>${xs.map((x) => `<li>${x}</li>`).join("")}</ol>`;
    const row = (sel) => () => $(sel)?.closest(".key-row");
    const shown = (el) => !!el && el.getClientRects().length > 0;
    const WAIT = t("연결되면 넘어가요");
    const steps = kind === "telegram" ? [
      { title: t("텔레그램으로 알림 받기"), body: p(t("일이 끝나거나 확인이 필요할 때 텔레그램으로 알려 줘요. 알림에 답장해서 이어서 일을 시킬 수도 있어요.")) + p(t("<b>준비물</b>: 휴대폰이나 컴퓨터의 텔레그램 앱 · 5분")), go: t("시작하기") },
      { title: t("나만 쓰는 봇을 만들어요"), body: ext("https://t.me/BotFather", t("텔레그램에서 BotFather 열기")) + ol([t("<code>/newbot</code>을 보내요."), t("봇 이름을 정해요. 예: 내 두레"), t("사용자 이름을 정해요. 끝이 <code>bot</code>이어야 해요. 예: mydure_bot")]), go: t("만들었어요") },
      { title: t("내 봇에게 먼저 말을 걸어요"), body: p(t("BotFather가 보낸 메시지의 <code>t.me/…bot</code> 링크를 눌러 내 봇을 열고 <b>시작</b>(Start)을 눌러요.")) + tip(t("두레가 알림을 보낼 대화방을 찾으려면 이 한 번이 꼭 필요해요.")), go: t("눌렀어요") },
      { target: row('[data-ch-input="telegram"]'), until: () => !!(msgState && msgState.telegram), wait: WAIT,
        title: t("토큰을 붙여 넣고 연결해요"), body: p(t("BotFather 메시지의 <b>토큰</b>(<code>숫자:글자</code>)을 복사해 여기에 붙여 넣고 <b>연결하기</b>를 눌러요.")) + tip(t("토큰은 봇의 열쇠예요. 다른 사람에게 보이지 않게 해 주세요. 두레는 컴퓨터의 안전한 저장소에만 넣어요.")) },
      { target: '[data-ch-test="telegram"]', title: t("시험 알림을 받아 봐요"), body: p(t("<b>시험으로 보내기</b>를 누르고 텔레그램에 \"시험으로 보낸 알림이에요\"가 왔는지 봐요.")), go: t("왔어요") },
      { target: () => shown($("#reply-tg")) ? $("#reply-tg") : $('[data-set="notifyReply"]')?.closest("label"), optional: true, wait: t("확인되면 넘어가요"),
        until: () => !!(replySt && replySt.telegram && replySt.telegram.verified),
        title: t("답장으로 이어서 하기 (선택)"), body: p(t("<b>메신저에서 답장으로 이어서 하기</b>를 켜고 <b>내 계정 확인</b>을 누른 뒤, 나온 6자리를 내 봇에게 보내요. 그 계정의 답장만 받아요.")) + tip(t("내가 쓴 부탁은 텔레그램 서버를 거쳐요. 위험한 일은 메신저에서 허용할 수 없어요.")) },
      { title: t("연결 끝! 🎉"), body: () => `<p class="tour__ok">${t("✓ 텔레그램 연결됨")}${replySt?.telegram?.verified ? " · " + t("✓ 내 계정 확인됨") : ""}</p>` + p(t("이제 두레 알림이 텔레그램으로 와요. 알림에 <b>답장</b>하면 그 대화로 보내고, 확인 요청에는 <b>허용·거부</b> 단추가 붙어요.")), go: t("끝내기") },
    ] : kind === "discord-hook" ? [
      { title: t("디스코드로 알림 받기"), body: p(t("디스코드 채널 하나로 두레 알림이 와요. 답장으로 이어서 하려면 봇으로 연결해요.")) + p(t("<b>준비물</b>: 내가 관리하는 디스코드 서버 · 3분")) + tip(t("서버가 없으면 디스코드 왼쪽의 <b>＋</b> → <b>직접 만들기</b>로 하나 만들어요.")), go: t("시작하기") },
      { title: t("채널에 웹후크를 만들어요"), body: ol([t("알림 받을 채널 이름 옆 <b>⚙ 채널 편집</b>"), t("<b>연동</b> → <b>웹후크</b> → <b>새 웹후크</b>"), t("이름을 \"두레\"로 바꾸면 알아보기 쉬워요.")]), go: t("만들었어요") },
      { target: row('[data-ch-input="discord"]'), until: () => !!dcBot.webhook, wait: WAIT,
        title: t("주소를 붙여 넣고 연결해요"), body: p(t("방금 만든 웹후크의 <b>웹후크 URL 복사</b>를 눌러 여기에 붙여 넣고 <b>연결하기</b>를 눌러요.")) + tip(t("이 주소를 아는 사람은 채널에 글을 올릴 수 있어요. 남에게 보이지 않게 해 주세요.")) },
      { target: '[data-ch-test="discord"]', title: t("시험 알림을 받아 봐요"), body: p(t("<b>시험으로 보내기</b>를 누르고 채널에 알림이 왔는지 봐요.")), go: t("왔어요") },
      { title: t("연결 끝! 🎉"), body: `<p class="tour__ok">${t("✓ 디스코드 연결됨")}</p>` + p(t("이제 두레 알림이 이 채널로 와요.")), go: t("끝내기") },
    ] : [
      { title: t("디스코드에서 답장까지 받기"), body: p(t("나만 쓰는 디스코드 봇을 만들어 내 서버에 추가해요. 알림에 답장하면 그 대화로 이어서 일을 시켜요.")) + p(t("<b>준비물</b>: 내가 관리하는 디스코드 서버 · 7분")) + tip(t("서버가 없으면 디스코드 왼쪽의 <b>＋</b> → <b>직접 만들기</b>로 하나 만들어요. 나만 있는 서버를 추천해요.")), go: t("시작하기") },
      { title: t("앱을 만들어요"), body: ext("https://discord.com/developers/applications", t("디스코드 개발자 페이지 열기")) + ol([t("오른쪽 위 <b>New Application</b>"), t("이름을 정해요. 예: 내 두레"), t("약관에 동의하고 <b>Create</b>")]), go: t("만들었어요") },
      { title: t("봇 설정에서 두 가지를 해요"), body: ol([t("왼쪽 <b>Bot</b> 메뉴를 열어요."), t("<b>Message Content Intent</b>를 켜고 <b>Save Changes</b>"), t("<b>Reset Token</b> → <b>Copy</b>로 토큰을 복사해요.")]) + tip(t("Message Content를 켜야 답장 글을 읽을 수 있어요. 토큰은 다시 볼 수 없으니 바로 붙여 넣어요.")), go: t("복사했어요") },
      { target: row("[data-dc-bot-input]"), until: () => !!dcBot.connected, wait: WAIT,
        title: t("토큰을 붙여 넣고 연결해요"), body: p(t("복사한 토큰을 여기에 붙여 넣고 <b>연결하기</b>를 눌러요.")) + tip(t("토큰은 봇의 열쇠예요. 두레는 컴퓨터의 안전한 저장소에만 넣어요.")) },
      { target: "[data-dc-invite]", until: () => !!(dcBot.guilds || dcBot.verified), wait: t("추가되면 넘어가요"),
        title: t("봇을 내 서버에 추가해요"), body: p(t("<b>내 서버에 봇 추가</b>를 누르면 디스코드가 열려요. 서버를 고르고 <b>승인</b>을 눌러요.")) + tip(t("봇이 받는 권한은 채널 보기 · 메시지 보내기 · 링크 첨부 · 지난 메시지 읽기뿐이에요.")) },
      { target: "[data-dc-code]", until: () => !!dcBot.verified, wait: t("확인되면 넘어가요"),
        onEnter: () => { if (!dcBot.verified && !(replySt && replySt.discord && replySt.discord.code)) dcVerify(); },
        title: t("알림 받을 채널에 숫자를 보내요"), body: p(t("알림을 받고 싶은 채널에 이 6자리를 보내요. 두레는 <b>숫자를 보낸 계정</b>과 <b>그 채널</b>을 기억해요.")) + tip(t("그 계정의 답장만 받아요. 숫자는 5분 동안 한 번만 쓸 수 있어요.")) },
      { title: t("연결 끝! 🎉"), body: () => `<p class="tour__ok">${esc(t("✓ 봇 연결됨 · ✓ #{channel} · ✓ 내 계정 확인됨", { channel: dcBot.channel || "" }))}</p>` + p(t("이제 알림이 이 채널로 와요. 알림에 <b>답장</b>하면 그 대화로 보내고, 확인 요청에는 <b>허용·거부</b> 단추가 붙어요."))
          + (dcBot.webhook ? tip(t("웹후크는 쉬게 둬요. 봇을 끊으면 다시 웹후크로 보내요.")) : ""),
        go: t("시험 알림 보내고 끝내기"), onGo: () => api("POST", "/api/notify/discord/test").then(() => toast(t("디스코드로 시험 알림을 보냈어요."))).catch((err) => toast(err.message)) },
    ];
    window.DureTour.start({ steps, stop: t("그만하기"), alive: () => dSet.open, onEnd: () => { guideOn = null; } });
    refreshNotify();
  }

  /* 사용 안내 (web/tour.js) */
  function startTour() {
    if (!window.DureTour) return;
    window.DureTour.start({
      agents: agents().filter((a) => a.installed !== false).map((a) => ({ name: a.name, ready: canTalk(a) })),
      onEnd: () => { S.tourDone = true; save(); },
    });
  }
  $("#tour-again")?.addEventListener("click", () => { dSet.close(); go("home"); setTimeout(startTour, 200); });

  /* 시작 도우미: AI 도구 설치 · 로그인 창 띄우기. 서버는 정해 둔 공식 명령만 실행한다 */
  const dSetup = $("#dlg-setup");
  const SU_INFO = {
    claude: { plan: "Claude Pro · Max 구독", maker: "Anthropic", account: "Claude" },
    codex: { plan: "ChatGPT Plus · Pro 구독", maker: "OpenAI", account: "ChatGPT" },
    antigravity: { plan: "구글 계정" },
  };
  let suItems = [], suView = { v: "list" }, suTimer = 0;
  const suName = (id) => agents().find((a) => a.id === id)?.name || id;
  const suReady = (it) => it.installed && it.loggedIn !== false;
  async function suLoad() { suItems = (await api("GET", "/api/setup")).items; }
  const suRow = (it, acts) => `<li><div class="who">${avatar(it.id, "sm")}<div><span class="name">${esc(suName(it.id))}</span><small>${t(SU_INFO[it.id]?.plan || "")}</small></div></div><div class="acts">${acts}</div>${it.job?.state === "failed" && it.job.tail ? `<pre>${esc(it.job.tail)}</pre>` : ""}</li>`;
  const suSpin = (label) => `<span class="su-pill wait"><span class="su-spin"></span>${label}</span>`;
  function suActs(it) {
    if (it.job?.state === "running") return suSpin(t("설치하는 중"));
    if (suReady(it)) return `<span class="su-pill ok">✓ ${t("준비됐어요")}</span>`;
    if (it.installed) return `<span class="su-pill warn">${t("로그인 필요")}</span><button type="button" class="btn small primary" data-su-login="${it.id}">${t("로그인하기")}</button>`;
    if (it.job?.state === "failed") return `<span class="su-pill warn">${t("설치하지 못했어요")}</span><button type="button" class="btn small" data-su-ask="${it.id}">${t("다시 시도")}</button>`;
    if (it.installCmd) return `<button type="button" class="btn small primary" data-su-ask="${it.id}">${t("설치하기")}</button>`;
    if (it.page) return `<a class="btn small" href="${esc(it.page)}" target="_blank" rel="noopener noreferrer">${t("받는 곳 열기")} ↗</a>`;
    return "";
  }
  const suHead = (n, title) => `<p class="su-step">${t("시작 준비 {n}/3", { n })}</p><h2>${title}</h2>`;
  function suRender() {
    const v = suView, it = suItems.find((x) => x.id === v.id);
    let h = "";
    if (v.v === "confirm" && it) {
      const info = SU_INFO[it.id] || {};
      h = suHead(1, t("{name}를 설치할까요?", { name: esc(suName(it.id)) })) + `
        <div class="b-perm"><p class="perm-note">${t("주의 · 프로그램 설치")}</p>
        <p><strong>${t("{maker} 공식 방법으로 설치해요", { maker: info.maker || "" })}</strong></p>
        <p class="su-muted">${t("1~2분 걸려요. 설치가 끝나면 로그인 창을 띄워 드릴게요.")}</p>
        <p class="su-muted">${t("실제로 실행할 명령")} <code>${esc(it.installCmd)}</code></p>
        <p class="su-muted">${t("두레는 정해 둔 공식 설치 명령만 실행해요. 다른 명령은 이 버튼으로 실행할 수 없어요.")}</p></div>
        <div class="dlg-foot"><button type="button" class="btn" data-su-go="list">${t("취소")}</button><button type="button" class="btn primary" data-su-install="${it.id}">${t("설치")}</button></div>`;
    } else if (v.v === "wait" && it) {
      h = suHead(2, t("열린 창에서 로그인해 주세요")) + `
        <p>${t("{name} 로그인 창을 열었어요. 브라우저에서 {account} 계정으로 로그인하면 돼요.", { name: esc(suName(it.id)), account: SU_INFO[it.id]?.account || "" })}</p>
        <ul class="su-ag">${suRow(it, suReady(it) ? `<span class="su-pill ok">✓ ${t("준비됐어요")}</span>` : suSpin(t("로그인 기다리는 중")))}</ul>
        <p class="su-muted">${t("로그인이 끝나면 여기에 저절로 ✓가 떠요.")} <button type="button" class="link-btn" data-su-login="${it.id}">${t("창이 안 보이면 다시 열기")}</button></p>
        <div class="dlg-foot"><button type="button" class="btn" data-su-go="list">${t("뒤로")}</button></div>`;
    } else if (v.v === "ready" && it) {
      h = suHead(3, t("준비됐어요")) + `
        <ul class="su-ag">${suRow(it, `<span class="su-pill ok">✓ ${t("준비됐어요")}</span>`)}</ul>
        <p>${t("이제 첫 대화를 시작해 볼까요? 다음부터는 사용 안내가 이어서 짚어 줘요.")}</p>
        <div class="dlg-foot"><button type="button" class="btn primary" data-su-done>${t("첫 대화 시작")}</button></div>`;
    } else {
      const ready = suItems.find(suReady);
      h = suHead(1, t("일을 맡길 AI를 준비해요")) + `
        <p>${t("쓰고 있는 유료 구독에 맞는 걸 하나만 준비하면 돼요.")}</p>
        <ul class="su-ag">${suItems.map((x) => suRow(x, suActs(x))).join("")}</ul>
        <p class="su-muted">${t("어떤 걸 골라야 할지 모르겠다면 Claude Code를 추천해요.")}</p>
        <div class="dlg-foot"><button type="button" class="btn" data-su-later>${t("나중에")}</button>${ready ? `<button type="button" class="btn primary" data-su-ready="${ready.id}">${t("다음")}</button>` : ""}</div>`;
    }
    dSetup.querySelector("#setup-body").innerHTML = h;
  }
  async function suTick() {
    try { await suLoad(); } catch (_) { return; }
    const v = suView, it = suItems.find((x) => x.id === v.id);
    if (v.v === "list" && v.after && it && it.job?.state !== "running") {   // 방금 설치가 끝남: 로그인이 필요하면 창을 띄운다
      suView = { v: "list" };
      if (it.installed && it.loggedIn === false) return suLogin(it.id);
      if (suReady(it)) suView = { v: "ready", id: it.id };
    } else if (v.v === "wait" && it && suReady(it)) suView = { v: "ready", id: it.id };
    suRender();
  }
  async function suLogin(id) {
    try { await api("POST", "/api/setup/login", { id }); suView = { v: "wait", id }; }
    catch (e) { toast(e.message); }
    suRender();
  }
  function suClose(done) {
    clearInterval(suTimer); suTimer = 0;
    S.setupDone = true; save();
    if (dSetup.open) dSetup.close();
    loadAgents(true).then(render);
    if (done && !S.tourDone) setTimeout(startTour, 300);
  }
  /** 시작 도우미 열기. auto면 준비된 AI가 하나라도 있을 때 열지 않는다. 열었으면 true */
  async function startSetup(auto) {
    try { await suLoad(); } catch (_) { return false; }
    if (auto && suItems.some(suReady)) { S.setupDone = true; save(); return false; }
    suView = { v: "list" }; suRender();
    if (!dSetup.open) dSetup.showModal();
    clearInterval(suTimer); suTimer = setInterval(suTick, 4000);
    return true;
  }
  dSetup?.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.suAsk) { suView = { v: "confirm", id: d.suAsk }; suRender(); }
    else if (d.suGo) { suView = { v: d.suGo }; suRender(); }
    else if (d.suInstall) {
      b.disabled = true;
      try { await api("POST", "/api/setup/install", { id: d.suInstall }); suView = { v: "list", id: d.suInstall, after: true }; await suTick(); }
      catch (err) { toast(err.message); b.disabled = false; }
    }
    else if (d.suLogin) suLogin(d.suLogin);
    else if (d.suReady) { suView = { v: "ready", id: d.suReady }; suRender(); }
    else if ("suLater" in d) suClose(false);
    else if ("suDone" in d) suClose(true);
  });
  dSetup?.addEventListener("close", () => { if (suTimer) suClose(false); });
  $("#setup-again")?.addEventListener("click", () => { dSet.close(); go("home"); setTimeout(() => startSetup(false), 200); });
})();
