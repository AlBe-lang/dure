// 두레 서버: 화면 파일 + API + WebSocket. 127.0.0.1에서만 연다.
import { Setup, withSetupDirs, type Opener, type Runner } from "./setup.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { homedir } from "node:os";
import { COOKIE, hostOk, originOk, readCookie, sameToken, tokenCookie } from "./auth.ts";
import { handleApi, type ApiContext } from "./api.ts";
import { rootNameFor, Store } from "./store.ts";
import { Sessions } from "./sessions.ts";
import { Notifier } from "./notify.ts";
import { DiscordReplies, TelegramReplies, type ReplyHost, type Sock } from "./reply.ts";
import { setServerLang, t } from "./i18n.ts";
import { defaultDataDir } from "./migrate.ts";
import { DEVICE_COOKIE, deviceCookie, findTailscale, Phone, PhoneError, serveOff, serveOn, tsRunner, tsState, waitCert, type FetchLike, type TsRun, type TsState } from "./phone.ts";

export const VERSION = "0.1.3";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "frame-ancestors 'none'",
};

export interface ServerOptions {
  port: number;          // 0이면 빈 포트를 알아서 고름 (시험용)
  token: string;
  webDir: string;
  homeDir?: string;      // 기본: 이 컴퓨터 사용자의 홈 (시험에서는 임시 폴더)
  dataDir?: string;      // 기본: ~/.dure
  pathEnv?: string;      // 에이전트를 찾을 PATH (기본: 지금 PATH)
  onSocket?: (ws: WebSocket) => void;
  fetchImpl?: ConstructorParameters<typeof Notifier>[1];   // 시험용: 메신저로 실제로 보내지 않고 요청만 받는다
  editorAppDirs?: string[];   // 시험용: 맥 앱을 찾을 폴더
  launchEditor?: ApiContext["launchEditor"];   // 시험용: 편집기를 실제로 띄우지 않음
  replyWaitSec?: number;      // 시험용: 텔레그램 새 메시지를 기다리는 초 (기본 25)
  discordSocket?: (url: string) => Sock;   // 시험용: 가짜 디스코드 게이트웨이
  notifyGapMs?: number;       // 시험용: 같은 종류 메신저 알림을 모으는 간격 (기본 1분)
  phonePort?: number;         // 휴대폰 입구 포트 (기본 8796, 시험은 0)
  tailscale?: TsRun | null;   // 시험용: 가짜 tailscale 명령 (null = 없음)
  pushFetch?: FetchLike;   // 시험용: 웹 푸시를 실제로 보내지 않음
  certCheck?: (dnsName: string, ip: string) => Promise<boolean>;
  setupRun?: Runner;    // 시험용: 설치·로그인 확인 명령을 실제로 실행하지 않음
  setupOpen?: Opener;   // 시험용: 로그인 창을 실제로 띄우지 않음   // 시험용: 인증서 준비 확인 (기본: 실제로 https 접속해 봄)
}

export interface Running {
  port: number;
  url: string;           // 토큰이 붙은 첫 접속 주소
  sessions: Sessions;
  close: () => Promise<void>;
}

function deny(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
  res.end(`<!doctype html><meta charset="utf-8"><title>두레</title>
<body style="font-family:system-ui;padding:40px;line-height:1.6">
<h1 style="font-size:20px">${t("들어올 수 없어요")}</h1><p>${message}</p></body>`);
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": TYPES[".json"], "Cache-Control": "no-store", ...SECURITY_HEADERS });
  res.end(JSON.stringify(body));
}

async function serveStatic(webDir: string, urlPath: string, res: ServerResponse) {
  const root = resolve(webDir);
  const rel = normalize(decodeURIComponent(urlPath === "/" ? "/index.html" : urlPath)).replace(/^([/\\])+/, "");
  const file = resolve(root, rel);
  // 화면 폴더 밖 파일은 절대 내보내지 않는다
  if (file !== root && !file.startsWith(root + sep)) return deny(res, 403, t("허용되지 않은 경로예요."));
  try {
    const s = await stat(file);
    if (!s.isFile()) return deny(res, 404, t("파일을 찾을 수 없어요."));
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache", ...SECURITY_HEADERS });
    res.end(body);
  } catch {
    deny(res, 404, t("파일을 찾을 수 없어요."));
  }
}

export function startServer(opts: ServerOptions): Promise<Running> {
  let port = opts.port;
  const homeDir = opts.homeDir ?? homedir();
  const api: ApiContext = {
    store: new Store(opts.dataDir ?? defaultDataDir(homeDir), homeDir),
    homeDir,
    // 직접 켤 때는 Claude Code 공식 설치 위치(~/.local/bin)도 찾아본다. 시험은 넘겨준 PATH만 쓴다
    pathEnv: opts.pathEnv ?? withSetupDirs(process.env.PATH ?? "", homeDir),
    version: VERSION,
    notifier: new Notifier(opts.pathEnv ?? process.env.PATH ?? "", opts.fetchImpl),
    editorAppDirs: opts.editorAppDirs,
    launchEditor: opts.launchEditor,
  };
  api.setup = new Setup(() => api.pathEnv, { run: opts.setupRun, open: opts.setupOpen });
  const sessions = new Sessions(homeDir, api.pathEnv, api.store, api.notifier);
  if (opts.notifyGapMs !== undefined) sessions.notifyGap(opts.notifyGapMs);
  const phone = new Phone(api.store.dir, { fetchImpl: opts.pushFetch });
  sessions.linkBase = () => (remote ? `https://${remote.st.dnsName}` : undefined);   // 휴대폰 연결이 켜져 있을 때만 메신저에 "두레에서 열기"
  const replyHost: ReplyHost = {
    enabled: async () => (await api.store.loadSettings()).notifyReply === true,
    send: (paneId, text) => sessions.fromMessenger(paneId, text),
    answer: (paneId, permId, allow) => sessions.answerFromMessenger(paneId, permId, allow),
    title: (paneId) => sessions.paneTitle(paneId),
  };
  api.replies = {
    telegram: new TelegramReplies(api.notifier, api.pathEnv, api.store.dir, replyHost, { waitSec: opts.replyWaitSec }),
    discord: new DiscordReplies(api.notifier, api.pathEnv, api.store.dir, replyHost, { open: opts.discordSocket }),
  };
  sessions.onWaiting = (n, name) => { void phone.notify(t("두레"), t("확인 필요 {n}개, {name}", { n, name })).catch(() => 0); };
  // 브라우저 화면은 쿠키로, VS Code 확장처럼 브라우저가 아닌 곳은 "Authorization: Bearer 표"로 들어온다.
  // 표는 켤 때마다 새로 만들고, 나만 읽을 수 있는 접속 파일(connect.json, 600)에만 적는다
  const bearer = (req: IncomingMessage) => { const h = req.headers.authorization; return !!h && h.startsWith("Bearer ") && sameToken(h.slice(7), opts.token); };
  const authed = (req: IncomingMessage) => sameToken(readCookie(req, COOKIE), opts.token) || bearer(req);


  /* ---------- 휴대폰 입구: 127.0.0.1의 다른 포트. Tailscale Serve만 이리로 이어 준다 ---------- */
  let tsBin: TsRun | null | undefined = opts.tailscale;
  const ts = async (): Promise<TsRun | null> => { if (tsBin === undefined) { const b = await findTailscale(api.pathEnv); tsBin = b ? tsRunner(b) : null; } return tsBin; };
  let remote: { server: ReturnType<typeof createServer>; port: number; st: TsState } | null = null;
  const rwss = new WebSocketServer({ noServer: true });
  const REMOTE_OPEN = new Set(["/pair", "/pair.html", "/logo.png", "/favicon.png", "/apple-touch-icon.png", "/manifest.webmanifest", "/i18n.js", "/i18n/en.js", "/i18n/ja.js", "/i18n/zh.js"]);
  // 휴대폰에서 되는 API. 나머지는 403
  const REMOTE_API = new Set(["GET /api/health", "GET /api/agents", "GET /api/settings"]);
  const fromMyTailnet = (req: IncomingMessage, st: TsState, rport: number) => {
    const host = req.headers.host ?? "", fwd = String(req.headers["x-forwarded-host"] ?? "");
    const hostOk = host === st.dnsName || (host === `127.0.0.1:${rport}` && fwd === st.dnsName);
    const login = String(req.headers["tailscale-user-login"] ?? "");
    const origin = req.headers.origin;
    return hostOk && !!st.login && login === st.login && (!origin || origin === `https://${st.dnsName}`);
  };
  const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let size = 0; const chunks: Buffer[] = [];
    for await (const c of req) { size += (c as Buffer).length; if (size > 8192) throw new PhoneError(413, t("보낸 내용이 너무 커요.")); chunks.push(c as Buffer); }
    try { const v = JSON.parse(Buffer.concat(chunks).toString("utf8")); return v && typeof v === "object" ? v : {}; } catch { return {}; }
  };
  async function remoteRequest(req: IncomingMessage, res: ServerResponse) {
    res.once("finish", () => { if (!req.readableEnded) req.resume(); });   // 읽지 않고 거절한 본문은 버린다 (다음 요청이 꼬이지 않게)
    const r = remote;
    if (!r || !fromMyTailnet(req, r.st, r.port)) return deny(res, 403, t("내 Tailscale 계정의 기기에서만 들어올 수 있어요."));
    const url = new URL(req.url ?? "/", "https://x");
    const changes = req.method !== "GET" && req.method !== "HEAD";
    if (changes && !req.headers.origin) return json(res, 403, { error: t("이 화면에서 보낸 요청이 아니에요.") });
    try {
      // 짝짓기 (아직 열쇠 없음)
      if (req.method === "POST" && url.pathname === "/pair/open") return json(res, 200, phone.phoneOpen((await body(req)).secret, String(req.headers["user-agent"] ?? "")));
      if (req.method === "POST" && url.pathname === "/pair/wait") {
        const w = phone.phoneWait((await body(req)).secret);
        if (w.state !== "ok") return json(res, 200, w);
        res.writeHead(200, { "Content-Type": TYPES[".json"], "Cache-Control": "no-store", "Set-Cookie": deviceCookie(w.token), ...SECURITY_HEADERS });
        return res.end(JSON.stringify({ state: "ok" }));
      }
      if (req.method === "GET" && REMOTE_OPEN.has(url.pathname)) return serveStatic(opts.webDir, url.pathname === "/pair" ? "/pair.html" : url.pathname, res);
      const dev = await phone.auth(readCookie(req, DEVICE_COOKIE));
      if (!dev) {
        if (url.pathname.startsWith("/api/")) return json(res, 401, { error: t("이 휴대폰은 아직 등록되지 않았어요.") });
        return deny(res, 401, t("이 휴대폰은 아직 등록되지 않았어요. 컴퓨터의 두레 설정 → 휴대폰에서 QR을 찍어 주세요."));
      }
      if (url.pathname === "/api/phone/me" && req.method === "GET") return json(res, 200, { name: dev.name, push: !!dev.push, vapidKey: await phone.vapidKey() });
      if (url.pathname === "/api/phone/push" && req.method === "POST") { await phone.subscribe(dev.id, (await body(req)).subscription); return json(res, 200, { ok: true }); }
      if (url.pathname === "/api/phone/push" && req.method === "DELETE") { await phone.unsubscribe(dev.id); return json(res, 200, { ok: true }); }
      if (url.pathname.startsWith("/api/")) {
        if (!REMOTE_API.has(`${req.method} ${url.pathname}`)) return json(res, 403, { error: t("휴대폰에서는 할 수 없어요. 컴퓨터에서 해 주세요.") });
        return handleApi(req, res, url, { ...api, port });
      }
      if (changes) return deny(res, 405, t("허용되지 않은 요청이에요."));
      return serveStatic(opts.webDir, url.pathname, res);
    } catch (e) {
      if (e instanceof PhoneError) return json(res, e.status, { error: e.message });
      return json(res, 500, { error: t("서버에서 문제가 생겼어요.") });
    }
  }
  // 인증서가 준비된 뒤에만 QR을 보여 준다 (먼저 들어가면 Safari가 "비공개 연결이 아님"을 띄움)
  let cert: "checking" | "ready" | "failed" = "checking", certFor = "", certRun = 0;
  function checkCert(st: TsState): void {
    const my = ++certRun;
    cert = "checking"; certFor = st.dnsName;
    (opts.certCheck ?? waitCert)(st.dnsName, st.ip)
      .then((ok) => { if (my === certRun) cert = ok ? "ready" : "failed"; }, () => { if (my === certRun) cert = "failed"; });
  }
  async function phoneOn(): Promise<void> {
    const run = await ts();
    const st = await tsState(run);
    if (!run || !st.running || !st.https || !st.dnsName || !st.login) throw new PhoneError(409, t("Tailscale 준비가 아직 안 됐어요. 설정 → 휴대폰의 안내를 따라 주세요."));
    if (!remote) {
      const srv = createServer((req, res) => { void remoteRequest(req, res); });
      srv.on("upgrade", async (req, socket, head) => {
        const r = remote;
        const dev = r && new URL(req.url ?? "/", "http://x").pathname === "/ws" && fromMyTailnet(req, r.st, r.port) && !!req.headers.origin
          ? await phone.auth(readCookie(req, DEVICE_COOKIE)) : null;
        if (!dev) { socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return socket.destroy(); }
        rwss.handleUpgrade(req, socket, head, (ws) => {
          ws.send(JSON.stringify({ type: "hello", version: VERSION, remote: true }));
          sessions.attach(ws, { id: dev.id, did: (a) => void phone.did(dev.id, a) });
        });
      });
      const rport = await new Promise<number>((ok, fail) => {
        srv.once("error", fail);
        srv.listen(opts.phonePort ?? 8796, "127.0.0.1", () => { const a = srv.address(); ok(typeof a === "object" && a ? a.port : 0); });
      }).catch(() => new Promise<number>((ok, fail) => { srv.removeAllListeners("error"); srv.once("error", fail); srv.listen(0, "127.0.0.1", () => { const a = srv.address(); ok(typeof a === "object" && a ? a.port : 0); }); }));
      remote = { server: srv, port: rport, st };
    }
    remote.st = st;
    try { await serveOn(run, st.dnsName, remote.port); }
    catch (e) { await closeRemote(); throw e; }
    if (cert !== "ready" || certFor !== st.dnsName) checkCert(st);
    await phone.setOn(true);
  }
  async function closeRemote() {
    const r = remote; remote = null;
    if (!r) return;
    rwss.clients.forEach((c) => c.terminate());
    await new Promise<void>((done) => r.server.close(() => done()));
  }
  async function phoneOff(keep = false): Promise<void> {
    const r = remote, run = await ts();
    if (r && run) await serveOff(run, r.st.dnsName, r.port).catch(() => {});
    await closeRemote();
    certRun++; cert = "checking";
    if (!keep) await phone.setOn(false);
  }
  api.phone = {
    phone,
    on: phoneOn,
    off: () => phoneOff(),
    async status() {
      const st = await tsState(await ts());
      return { on: !!remote, port: remote?.port ?? null, address: remote ? `https://${remote.st.dnsName}` : st.dnsName ? `https://${st.dnsName}` : "", tailscale: { installed: st.installed, running: st.running, loggedIn: st.loggedIn, https: st.https },
        cert: remote ? cert : null, pairing: phone.pairingView(), devices: await phone.list() };
    },
    pairUrl: (secret: string) => (remote ? `https://${remote.st.dnsName}/pair#${secret}` : ""),
    certReady: () => !!remote && cert === "ready",
    recheckCert: () => { if (remote && cert !== "checking") checkCert(remote.st); },
  };

  const server = createServer(async (req, res) => {
    if (!hostOk(req, port)) return deny(res, 403, t("이 주소로는 들어올 수 없어요. 두레가 연 주소를 쓰세요."));
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);

    // 처음 접속: 주소에 실린 토큰을 쿠키로 바꾸고, 주소에서 토큰을 지운다
    const tok = url.searchParams.get("t");
    if (tok !== null) {
      if (!sameToken(tok, opts.token)) return deny(res, 403, t("접속 열쇠가 맞지 않아요. 두레를 다시 실행하세요."));
      res.writeHead(302, { "Set-Cookie": tokenCookie(opts.token), Location: "/", ...SECURITY_HEADERS });
      return res.end();
    }
    // 카카오 로그인에서 돌아옴: 다른 사이트에서 넘어온 요청이라 SameSite=Strict 쿠키가 오지 않는다.
    // 쿠키 대신 우리가 만든 한 번용 state(10분)로만 확인하고, 결과만 보여 준다 (아무것도 돌려주지 않음)
    if (url.pathname === "/oauth/kakao" && req.method === "GET") {
      let ok = true, msg = t("카카오톡 연결이 끝났어요. 이 창을 닫고 두레로 돌아가세요.");
      try {
        if (url.searchParams.get("error")) throw new Error(t("카카오 로그인을 취소했거나 동의하지 않았어요."));
        await api.notifier.kakaoCallback(String(url.searchParams.get("code") ?? ""), String(url.searchParams.get("state") ?? ""));
      } catch (e) { ok = false; msg = e instanceof Error ? e.message : t("카카오 로그인을 끝내지 못했어요."); }
      res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
      return res.end(`<!doctype html><meta charset="utf-8"><title>${t("카카오톡 연결")}</title><body style="font:16px system-ui;padding:40px;max-width:520px;margin:auto"><h1 style="font-size:20px">${ok ? t("연결됐어요") : t("연결하지 못했어요")}</h1><p>${msg.replace(/[<>&"]/g, "")}</p><p><a href="/">${t("두레로 돌아가기")}</a></p></body>`);
    }
    if (!authed(req)) return deny(res, 403, t("접속 열쇠가 없어요. 터미널에 나온 주소로 다시 여세요."));

    if (url.pathname.startsWith("/api/")) {
      if (!originOk(req, port)) return json(res, 403, { error: t("다른 사이트에서 온 요청이에요.") });
      // 무언가를 바꾸는 요청은 우리 화면에서 보낸 것(Origin이 있는 것)만 받는다
      const changes = req.method !== "GET" && req.method !== "HEAD";
      if (changes && !req.headers.origin && !bearer(req)) return json(res, 403, { error: t("이 화면에서 보낸 요청이 아니에요.") });
      return handleApi(req, res, url, { ...api, port });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return deny(res, 405, t("허용되지 않은 요청이에요."));
    return serveStatic(opts.webDir, url.pathname, res);
  });

  // 확장은 WebSocket 머리를 못 바꿔서 하위 프로토콜에 표를 싣는다: ["dure", "dure.bearer.<표>"]. 서버는 "dure"만 돌려준다
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (set) => (set.has("dure") ? "dure" : false) });
  const wsBearer = (req: IncomingMessage) => String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((x) => x.trim())
    .some((p) => p.startsWith("dure.bearer.") && sameToken(p.slice(12), opts.token));
  server.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    // 브라우저는 WebSocket에 항상 Origin을 붙인다. 없거나 다르면 거절
    const browserOk = !!req.headers.origin && sameToken(readCookie(req, COOKIE), opts.token);
    if (path !== "/ws" || !hostOk(req, port) || !originOk(req, port) || !(browserOk || wsBearer(req))) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: "hello", version: VERSION }));
      sessions.attach(ws);
      opts.onSocket?.(ws);
    });
  });

  // 서버가 쓰는 말의 언어: 저장된 설정에서 한 번 읽는다 ("" = 컴퓨터 따라가기 → 서버는 한국어)
  const connectFile = join(api.store.dir, "connect.json");
  const restored = api.store.loadSettings().then((s) => { setServerLang(s.lang || "ko"); api.store.rootName = rootNameFor(s.lang); })
    .then(() => sessions.restore())   // 지난번에 열어 둔 창을 "쉬는 중"으로 되살린다
    .then(async () => { if (await phone.isOn()) await phoneOn().catch(() => {}); })   // 휴대폰 연결을 켜 두었으면 다시 연다 (Tailscale이 안 되면 꺼진 채로)
    .then(() => { void api.replies?.telegram.sync().catch(() => {}); void api.replies?.discord.sync().catch(() => {}); });   // 답장으로 이어서 하기를 켜 두었으면 다시 가져오기 시작
  return restored.then(() => new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(opts.port, "127.0.0.1", () => {
      const addr = server.address();
      port = typeof addr === "object" && addr ? addr.port : opts.port;
      // 접속 파일: VS Code 확장이 읽는다. 폴더 700, 파일 600
      // 파일을 다 쓴 뒤에 켜졌다고 알린다 (바로 읽어도 있게)
      void mkdir(api.store.dir, { recursive: true, mode: 0o700 })
        .then(() => writeFile(connectFile, JSON.stringify({ port, token: opts.token, pid: process.pid, version: VERSION }), { mode: 0o600 }))
        .then(() => chmod(connectFile, 0o600)).catch(() => {}).then(() => ok({
        port,
        url: `http://127.0.0.1:${port}/?t=${opts.token}`,
        sessions,
        close: async () => {
          api.replies?.telegram.stop(); api.replies?.discord.stop();   // 메신저 답장 받기를 멈춘다
          await sessions.closeAll();   // 에이전트 프로세스를 남기지 않는다
          await phoneOff(true);        // 휴대폰 입구를 닫고 Tailscale serve도 끈다 (다음에 켜면 되살림)
          try { if (JSON.parse(await readFile(connectFile, "utf8")).token === opts.token) await rm(connectFile); } catch { /* 없거나 다른 두레의 것 */ }
          await new Promise<void>((done) => { wss.clients.forEach((c) => c.terminate()); wss.close(); server.close(() => done()); });
        },
      }));
    });
  }));
}

// 화면 폴더: 소스로 켤 때는 server/../web, npm으로 설치해 dist/server에서 켤 때는 dist/server/../../web
export const WEB_DIR = [join(import.meta.dirname, "..", "web"), join(import.meta.dirname, "..", "..", "web")]
  .find((d) => existsSync(join(d, "index.html"))) ?? join(import.meta.dirname, "..", "web");

