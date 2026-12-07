// 두레 VS Code 확장: 옆 패널에서 대화 보기 · 부탁하기 · 권한 허용.
// - 내 컴퓨터에서 켠 두레 서버(127.0.0.1)에만 연결한다. 접속 표는 두레가 켤 때 적는 접속 파일(600)에서 읽는다
// - 패널 화면(webview)은 두레에 직접 붙지 않는다. 이 확장 본체가 주고받고, 화면과는 postMessage로만 말한다
// - 바뀐 파일은 이 VS Code에서 연다 (대화 폴더 안만)
"use strict";
const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const I18N = require("./media/i18n.js");
const t = I18N.make(I18N.pick(vscode.env.language));   // VS Code 표시 언어

const PANE_ID = /^[A-Za-z0-9_-]{1,40}$/;

function connectFile() {
  const custom = vscode.workspace.getConfiguration("dure").get("connectFile");
  return custom || path.join(os.homedir(), ".dure", "connect.json");
}

/** 접속 파일을 읽는다. 없거나, 두레가 꺼졌거나, 내 것이 아니면 null */
function readConnect() {
  const f = connectFile();
  try {
    const st = fs.statSync(f);
    if (process.platform !== "win32" && ((st.mode & 0o077) !== 0 || st.uid !== process.getuid())) return null;   // 다른 사람이 읽거나 쓸 수 있으면 믿지 않는다
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!Number.isInteger(j.port) || j.port < 1 || j.port > 65535 || typeof j.token !== "string" || !/^[A-Za-z0-9_-]{8,200}$/.test(j.token)) return null;
    if (Number.isInteger(j.pid)) { try { process.kill(j.pid, 0); } catch (e) { if (e.code === "ESRCH") return null; } }
    return { port: j.port, token: j.token };
  } catch { return null; }
}

class Dure {
  constructor(ctx) {
    this.ctx = ctx;
    this.conn = null; this.ws = null; this.view = null;
    this.state = { connected: false, sessions: {}, groups: [], agents: [] };
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.status.command = "dure.focus";
    this.retry = null;
  }

  base() { return `http://127.0.0.1:${this.conn.port}`; }
  async api(method, p, body) {
    const r = await fetch(this.base() + p, { method, headers: { authorization: `Bearer ${this.conn.token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  /** 연결: 접속 파일 → WebSocket(하위 프로토콜에 표). 끊기면 5초 뒤 다시 */
  connect() {
    clearTimeout(this.retry);
    const c = readConnect();
    if (!c) return this.setConnected(false);
    if (this.ws && this.conn && this.conn.port === c.port && this.conn.token === c.token && this.ws.readyState <= 1) return;
    this.conn = c;
    if (typeof WebSocket !== "function") { this.setConnected(false); return; }
    let ws;
    try { ws = new WebSocket(`ws://127.0.0.1:${c.port}/ws`, ["dure", `dure.bearer.${c.token}`]); } catch { return this.later(); }
    this.ws = ws;
    ws.onopen = async () => {
      ws.send(JSON.stringify({ t: "attach" }));
      try { this.state.agents = (await this.api("GET", "/api/agents")).agents.map((a) => ({ id: a.id, name: a.name, color: a.color, talk: !!a.talk })); } catch { this.state.agents = []; }
      this.setConnected(true);
    };
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(String(ev.data)); } catch { return; } this.onServer(m); };
    ws.onclose = () => { if (this.ws === ws) { this.ws = null; this.setConnected(false); this.later(); } };
    ws.onerror = () => {};
  }
  later() { clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), 5000); }

  setConnected(on) {
    this.state.connected = on;
    if (!on) { this.state.sessions = {}; this.state.groups = []; }
    vscode.commands.executeCommand("setContext", "dure.connected", on);
    this.post({ type: "state", state: this.state });
    this.updateCount();
    if (!on) this.later();
  }

  onServer(m) {
    const S = this.state.sessions;
    if (m.t === "snapshot") { this.state.sessions = {}; for (const s of m.sessions || []) this.state.sessions[s.paneId] = { paneId: s.paneId, agent: s.agent, folder: s.folder, title: s.title || "", log: s.log || [] }; this.post({ type: "state", state: this.state }); }
    else if (m.t === "groups") { this.state.groups = m.groups || []; this.post({ type: "groups", groups: this.state.groups }); }
    else if (m.t === "opened") { const s = S[m.paneId] || (S[m.paneId] = { paneId: m.paneId, agent: "", folder: m.folder, title: "", log: [] }); s.folder = m.folder; s.title = m.title || s.title; this.post({ type: "opened", paneId: m.paneId, folder: s.folder, title: s.title }); }
    else if (m.t === "event") { const s = S[m.paneId]; if (s) { s.log.push(m.e); if (s.log.length > 2000) s.log.splice(0, s.log.length - 2000); } this.post({ type: "event", paneId: m.paneId, e: m.e }); }
    else if (m.t === "error") this.post({ type: "error", paneId: m.paneId, message: String(m.message || "") });
    if (m.t === "snapshot" || m.t === "event") this.updateCount();
  }

  /** 확인이 필요한 대화 수: 아이콘 숫자와 아래 상태줄 */
  updateCount() {
    let n = 0;
    for (const s of Object.values(this.state.sessions)) {
      const st = [...s.log].reverse().find((e) => e.type === "status");
      if (st && st.status === "waiting") n++;
    }
    if (this.view) this.view.badge = n ? { value: n, tooltip: t("확인 필요 {n}", { n }) } : undefined;
    if (!this.state.connected) { this.status.text = "$(circle-outline) " + t("두레: 꺼짐"); }
    else this.status.text = n ? "$(bell-dot) " + t("두레: 확인 필요 {n}", { n }) : "$(check) " + t("두레");
    this.status.show();
  }

  post(msg) { this.view?.webview.postMessage(msg); }
  wsSend(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  /** 패널 화면에서 온 말: 정해진 것만 받는다 */
  async fromView(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "ready") { this.post({ type: "state", state: this.state }); return; }
    if (m.type === "start") return this.start();
    if (m.type === "browser") return this.openBrowser();
    if (m.type === "new") return this.newChat();
    if (!PANE_ID.test(String(m.paneId || "")) || !this.state.sessions[m.paneId]) return;
    if (m.type === "send" && typeof m.text === "string" && m.text.trim()) this.wsSend({ t: "send", paneId: m.paneId, text: m.text.slice(0, 20000) });
    else if (m.type === "permission" && typeof m.id === "string") this.wsSend({ t: "permission", paneId: m.paneId, id: m.id, allow: !!m.allow, always: !!m.always });
    else if (m.type === "file" && typeof m.file === "string") this.openFile(this.state.sessions[m.paneId].folder, m.file);
  }

  /** 바뀐 파일 열기: 대화 폴더 안에서만. 이름만 오면 하위 폴더(깊이 4)에서 찾는다 */
  async openFile(folder, file) {
    const home = os.homedir();
    const dir = folder === "~" ? home : folder.startsWith("~/") ? path.join(home, folder.slice(2)) : folder;
    if (!path.isAbsolute(dir) || path.isAbsolute(file) || /(^|[\\/])\.\.([\\/]|$)/.test(file) || /[\0\r\n]/.test(file)) return;
    let real;
    try { real = fs.realpathSync(dir); } catch { return vscode.window.showWarningMessage(t("대화 폴더를 찾지 못했어요.")); }
    let hit = path.join(real, file);
    if (!fs.existsSync(hit) || !fs.statSync(hit).isFile()) hit = findByName(real, path.basename(file), 4, { n: 2000 });
    if (!hit) return vscode.window.showWarningMessage(t("{name} 파일을 찾지 못했어요.", { name: path.basename(file) }));
    const r = fs.realpathSync(hit);
    if (r !== real && !r.startsWith(real + path.sep)) return;
    await vscode.window.showTextDocument(vscode.Uri.file(r), { preview: false });
  }

  async openBrowser() {
    const c = readConnect(); if (!c) return this.start();
    await vscode.env.openExternal(vscode.Uri.parse(`http://127.0.0.1:${c.port}/?t=${c.token}`));
  }

  /** 두레 켜기: dure 명령을 셸 없이 켜고, 접속 파일이 생길 때까지 기다린다 */
  async start() {
    if (readConnect()) return this.connect();
    const extra = process.platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local", "bin")];
    const PATH = [process.env.PATH || "", ...extra].filter(Boolean).join(path.delimiter);
    const cmd = process.platform === "win32" ? "dure.cmd" : "dure";
    await new Promise((done) => {
      let p;
      try { p = spawn(cmd, ["--no-open"], { detached: true, stdio: "ignore", env: { ...process.env, PATH }, windowsHide: true, shell: false }); }
      catch { vscode.window.showErrorMessage(t("두레를 켜지 못했어요. 터미널에서 dure를 입력해 켜 주세요.")); return done(); }
      p.once("error", () => { vscode.window.showErrorMessage(t("두레를 켜지 못했어요. 터미널에서 dure를 입력해 켜 주세요.")); done(); });
      p.once("spawn", () => { p.unref(); done(); });
    });
    for (let i = 0; i < 40; i++) { if (readConnect()) return this.connect(); await new Promise((r) => setTimeout(r, 250)); }
  }

  /** 새 대화: 에이전트를 고르고, 지금 연 폴더(홈 안)나 고른 폴더에서 연다 */
  async newChat() {
    if (!this.state.connected) return this.start();
    const talk = this.state.agents.filter((a) => a.talk);
    if (!talk.length) return vscode.window.showWarningMessage(t("대화할 수 있는 에이전트가 없어요. 두레의 에이전트 관리에서 확인해 주세요."));
    const pick = talk.length === 1 ? talk[0] : (await vscode.window.showQuickPick(talk.map((a) => ({ label: a.name, a })), { placeHolder: t("에이전트") }))?.a;
    if (!pick) return;
    const home = fs.realpathSync(os.homedir());
    let folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    try { folder = folder && fs.realpathSync(folder); } catch { folder = undefined; }
    if (!folder || !(folder === home || folder.startsWith(home + path.sep))) {
      const got = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, defaultUri: vscode.Uri.file(home) });
      if (!got) return;
      folder = got[0].fsPath;
    }
    let s = {}; try { s = (await this.api("GET", "/api/settings")).settings || {}; } catch {}
    const paneId = "v" + crypto.randomBytes(6).toString("hex");
    this.wsSend({ t: "open", paneId, agent: pick.id, folder, perm: (s.agentPerm || {})[pick.id] || "ask", rules: typeof s.rules === "string" ? s.rules : "", visual: s.visual || "diagram", auth: (s.agentAuth || {})[pick.id] === "api" ? "api" : "sub" });
    this.state.sessions[paneId] = { paneId, agent: pick.id, folder, title: "", log: [] };
    this.post({ type: "state", state: this.state, open: paneId });
  }

  resolve(view) {
    this.view = view;
    const media = vscode.Uri.joinPath(this.ctx.extensionUri, "media");
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = crypto.randomBytes(16).toString("base64");
    const u = (f) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, f));
    view.webview.html = `<!doctype html><html lang="${String(vscode.env.language).replace(/[^A-Za-z-]/g, "")}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; img-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${u("panel.css")}"></head>
<body><main id="app"></main><script nonce="${nonce}" src="${u("i18n.js")}"></script><script nonce="${nonce}" src="${u("panel.js")}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m) => this.fromView(m));
    view.onDidDispose(() => { if (this.view === view) this.view = null; });
    this.updateCount();
  }
}

function findByName(root, name, depth, budget) {
  let list; try { list = fs.readdirSync(root, { withFileTypes: true }); } catch { return null; }
  for (const d of list) if (d.isFile() && d.name === name) return path.join(root, d.name);
  if (depth <= 0) return null;
  for (const d of list) {
    if (--budget.n < 0) return null;
    if (d.isDirectory() && !d.name.startsWith(".") && !["node_modules", "dist", "build", "__pycache__"].includes(d.name)) {
      const hit = findByName(path.join(root, d.name), name, depth - 1, budget); if (hit) return hit;
    }
  }
  return null;
}

function activate(ctx) {
  const d = new Dure(ctx);
  ctx.subscriptions.push(
    d.status,
    vscode.window.registerWebviewViewProvider("dure.panel", { resolveWebviewView: (v) => d.resolve(v) }, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("dure.newChat", () => d.newChat()),
    vscode.commands.registerCommand("dure.openInBrowser", () => d.openBrowser()),
    vscode.commands.registerCommand("dure.start", () => d.start()),
    vscode.commands.registerCommand("dure.focus", () => vscode.commands.executeCommand("dure.panel.focus")),
    // vscode://albe-lang.dure/focus(?pane=대화) 주소로 패널·대화 열기 (두레 앱에서 "VS Code에서 보기"로 쓸 수 있음)
    vscode.window.registerUriHandler({ handleUri: async (uri) => {
      if (uri.path !== "/focus") return;
      await vscode.commands.executeCommand("dure.panel.focus");
      const pane = new URLSearchParams(uri.query).get("pane");   // ?pane=… 그 대화를 연다
      if (pane && PANE_ID.test(pane) && d.state.sessions[pane]) setTimeout(() => d.post({ type: "state", state: d.state, open: pane }), 300);
    } }),
    { dispose: () => { clearTimeout(d.retry); d.ws?.close(); } },
  );
  // 두레가 나중에 켜지면 알아서 붙는다
  try { const dir = path.dirname(connectFile()); if (fs.existsSync(dir)) { const w = fs.watch(dir, () => setTimeout(() => d.connect(), 200)); ctx.subscriptions.push({ dispose: () => w.close() }); } } catch {}
  d.connect();
  d.updateCount();
}

module.exports = { activate, deactivate() {}, readConnect, findByName };
