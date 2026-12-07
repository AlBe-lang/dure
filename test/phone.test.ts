// 휴대폰 연결: 짝짓기 · 기기 열쇠 · 휴대폰 입구 막기 · 웹 푸시 암호화
// 실제 tailscale은 부르지 않는다 (가짜 명령). 실제 푸시 서버로 보내지 않는다 (가짜 fetch)
import { fakeNode, SYS_PATH, WIN } from "./helpers/fake.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { createServer as createNetServer } from "node:net";
import { createDecipheriv, createECDH, createHmac, randomBytes, createPublicKey, verify } from "node:crypto";
import { WebSocket } from "ws";
import { startServer } from "../server/main.ts";
import { certOk, DAY, encryptPush, Phone, validSub, type TsRun } from "../server/phone.ts";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

/* ---------- 웹 푸시: 받는 쪽처럼 풀어 본다 (RFC 8291) ---------- */
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number) =>
  createHmac("sha256", createHmac("sha256", salt).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
function receiver() {
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, sub: { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } } };
}
function decrypt(rcv: ReturnType<typeof receiver>, msg: Buffer): string {
  const salt = msg.subarray(0, 16), idlen = msg[20], asPub = msg.subarray(21, 21 + idlen), enc = msg.subarray(21 + idlen);
  const uaPub = rcv.ecdh.getPublicKey();
  const ikm = hkdf(rcv.auth, rcv.ecdh.computeSecret(asPub), Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]), 32);
  const d = createDecipheriv("aes-128-gcm", hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16), hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12));
  d.setAuthTag(enc.subarray(enc.length - 16));
  const plain = Buffer.concat([d.update(enc.subarray(0, enc.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2);   // 마지막 조각 표시
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

test("웹 푸시: 암호화한 것을 받는 쪽이 풀 수 있고, 푸시 서버 주소만 받는다", () => {
  const r = receiver();
  assert.equal(decrypt(r, encryptPush(Buffer.from("확인 필요 1개"), r.sub.keys.p256dh, r.sub.keys.auth)), "확인 필요 1개");
  assert.ok(validSub(r.sub));
  for (const endpoint of ["http://web.push.apple.com/a", "https://evil.example/a", "https://127.0.0.1/a", "https://web.push.apple.com:8443/a", "https://fcm.googleapis.com.evil.example/a"])
    assert.equal(validSub({ ...r.sub, endpoint }), null, endpoint);
  assert.equal(validSub({ ...r.sub, keys: { ...r.sub.keys, auth: "AAAA" } }), null);
});

test("페어링: 1회용 · 5분 · 틀린 시도 5번 · 열쇠는 한 번만, 지문만 저장 · 30일", async () => {
  let now = 1_000_000;
  const dir = tmp("dure-phone-");
  const ph = new Phone(dir, { now: () => now });
  // 틀린 값 5번이면 그 QR은 버린다
  let { secret } = ph.startPairing();
  for (let i = 0; i < 5; i++) assert.throws(() => ph.phoneOpen("nope", "iPhone"), { status: 403 });
  assert.throws(() => ph.phoneOpen(secret, "iPhone"), { status: 410 });
  // 5분이 지나면 못 쓴다
  ({ secret } = ph.startPairing()); now += 5 * 60 * 1000 + 1;
  assert.throws(() => ph.phoneOpen(secret, "iPhone"), { status: 410 });
  // 정상: 숫자 → 컴퓨터가 답하기 전엔 기다림 → 맞아요 → 열쇠 한 번
  ({ secret } = ph.startPairing());
  const { code } = ph.phoneOpen(secret, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)");
  assert.match(code, /^\d{6}$/);
  assert.throws(() => ph.phoneOpen(secret, "other"), { status: 409 });   // 다른 휴대폰은 같은 QR을 못 연다
  assert.deepEqual(ph.pairingView(), { state: "check", code, name: "iPhone", expires: ph.pairingView().expires });
  assert.deepEqual(ph.phoneWait(secret), { state: "waiting" });
  await ph.answer(true);
  const w = ph.phoneWait(secret);
  assert.equal(w.state, "ok");
  const token = (w as any).token as string;
  assert.throws(() => ph.phoneWait(secret), { status: 410 });            // 두 번은 안 준다
  const saved = readFileSync(join(dir, "devices.json"), "utf8");
  assert.equal(saved.includes(token), false);                           // 열쇠 자체는 저장하지 않음
  if (!WIN) assert.equal(statSync(join(dir, "devices.json")).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
  const dev = await ph.auth(token);
  assert.equal(dev?.name, "iPhone");
  assert.equal(await ph.auth(token + "x"), null);
  // "아니에요"면 열쇠 없음
  ({ secret } = ph.startPairing()); ph.phoneOpen(secret, "Android");
  await ph.answer(false);
  assert.deepEqual(ph.phoneWait(secret), { state: "no" });
  // 30일 안 쓰면 끊긴다
  now += 30 * DAY + 1;
  assert.equal(await ph.auth(token), null);
  assert.deepEqual(await ph.list(), []);
});

test("웹 푸시 보내기: VAPID 서명 · 내용 암호화 · 410이면 구독 지움", async () => {
  const sent: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
  let status = 201;
  const dir = tmp("dure-push-");
  const ph = new Phone(dir, { fetchImpl: async (url, init) => { sent.push({ url, headers: init.headers, body: init.body }); return { status }; } });
  const { secret } = ph.startPairing(); ph.phoneOpen(secret, "iPhone"); await ph.answer(true);
  const token = (ph.phoneWait(secret) as any).token;
  const dev = (await ph.auth(token))!;
  const r = receiver();
  await assert.rejects(ph.subscribe(dev.id, { ...r.sub, endpoint: "https://evil.example/x" }), { status: 400 });
  await ph.subscribe(dev.id, r.sub);
  assert.equal(await ph.notify("두레", "확인 필요 1개, 사진 정리"), 1);
  const s = sent[0];
  assert.equal(s.url, r.sub.endpoint);
  assert.equal(s.headers["Content-Encoding"], "aes128gcm");
  assert.deepEqual(JSON.parse(decrypt(r, s.body)), { title: "두레", body: "확인 필요 1개, 사진 정리" });
  // VAPID: k=공개키로 t=의 서명이 맞고, aud는 푸시 서버 주소
  const m = s.headers.Authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/)!;
  const pub = Buffer.from(m[4], "base64url");
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
  assert.ok(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m[3], "base64url")));
  assert.equal(JSON.parse(Buffer.from(m[2], "base64url").toString()).aud, "https://web.push.apple.com");
  if (!WIN) assert.equal(statSync(join(dir, "vapid.json")).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
  status = 410;
  await ph.notify("두레", "x");
  assert.equal((await ph.list())[0].push, false);
});

/* ---------- 서버: 휴대폰 입구 ---------- */
const DNS = "my-mac.tail-test.ts.net", LOGIN = "me@example.com";
function fakeTailscale(opts: { funnel?: boolean } = {}) {
  const calls: string[][] = [];
  let proxy = "";
  const run: TsRun = async (args) => {
    calls.push(args);
    if (args[0] === "status") return { code: 0, stdout: JSON.stringify({ BackendState: "Running", CertDomains: [DNS], Self: { DNSName: DNS + ".", UserID: 7, TailscaleIPs: ["fd7a:115c::7", "100.64.0.7"] }, User: { "7": { LoginName: LOGIN } } }) };
    if (args[0] === "serve" && args[1] === "status") return { code: 0, stdout: JSON.stringify(proxy ? { TCP: { "443": { HTTPS: true } }, Web: { [`${DNS}:443`]: { Handlers: { "/": { Proxy: proxy } } } }, ...(opts.funnel ? { AllowFunnel: { [`${DNS}:443`]: true } } : {}) } : opts.funnel ? { AllowFunnel: { [`${DNS}:443`]: true } } : {}) };
    if (args[0] === "serve" && args.includes("off")) { proxy = ""; return { code: 0, stdout: "" }; }
    if (args[0] === "serve") { proxy = args[args.length - 1]; return { code: 0, stdout: "" }; }
    return { code: 1, stdout: "" };
  };
  return { run, calls, proxy: () => proxy };
}
const rq = (port: number, method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => new Promise<{ status: number; headers: any; json: any }>((done, fail) => {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const r = request({ host: "127.0.0.1", port, method, path, headers: { ...(data ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) } : {}), ...headers } }, (res) => {
    let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => { let j; try { j = JSON.parse(s); } catch { j = s; } done({ status: res.statusCode!, headers: res.headers, json: j }); });
  });
  r.on("error", fail); if (data) r.write(data); r.end();
});

test("휴대폰 입구: 내 tailnet · 내 계정만, 등록된 기기만, 되는 일만", async () => {
  const root = tmp("dure-remote-");
  const home = join(root, "home"), dataDir = join(root, "data"), web = join(root, "web");
  mkdirSync(join(home, "에이전트작업"), { recursive: true }); mkdirSync(web); writeFileSync(join(web, "index.html"), "ok"); writeFileSync(join(web, "pair.html"), "pair");
  mkdirSync(dataDir); writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ lang: "ko" }));
  const TOKEN = "remote-token_abc";
  const fake = fakeTailscale();
  const run = await startServer({ port: 0, token: TOKEN, webDir: web, homeDir: home, dataDir, pathEnv: SYS_PATH, phonePort: 0, tailscale: fake.run, certCheck: async () => true });
  const pc = { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` };   // 컴퓨터 화면
  try {
    const off = await rq(run.port, "GET", "/api/phone", pc);
    assert.equal(off.json.on, false); assert.equal(off.json.tailscale.https, true);
    assert.equal((await rq(run.port, "POST", "/api/phone/pair", pc)).status, 409);   // 켜기 전엔 QR 없음
    const on = await rq(run.port, "POST", "/api/phone/on", pc);
    assert.equal(on.status, 200); assert.equal(on.json.on, true); assert.equal(on.json.address, `https://${DNS}`);
    const rp = on.json.port as number;
    assert.equal(fake.proxy(), `http://127.0.0.1:${rp}`);   // tailscale serve가 휴대폰 입구로 잇는다

    const phone = { host: DNS, "tailscale-user-login": LOGIN };
    const po = { ...phone, origin: `https://${DNS}` };
    // 내 tailnet 이름 · 내 계정이 아니면 들어올 수 없다
    assert.equal((await rq(rp, "GET", "/", { host: `127.0.0.1:${rp}` })).status, 403);
    assert.equal((await rq(rp, "GET", "/", { ...phone, "tailscale-user-login": "other@example.com" })).status, 403);
    assert.equal((await rq(rp, "GET", "/", { host: DNS })).status, 403);                         // Funnel(공개)로 온 요청엔 계정 정보가 없다
    assert.equal((await rq(rp, "GET", "/", { ...phone, origin: "https://evil.example" })).status, 403);
    // 컴퓨터용 열쇠는 휴대폰 입구에서 안 받는다
    assert.equal((await rq(rp, "GET", "/api/health", { ...phone, cookie: `dure_token=${TOKEN}` })).status, 401);
    assert.equal((await rq(rp, "GET", "/api/health", { ...phone, authorization: `Bearer ${TOKEN}` })).status, 401);
    assert.equal((await rq(rp, "GET", "/pair", phone)).status, 200);

    // 짝짓기
    const pair = await rq(run.port, "POST", "/api/phone/pair", pc);
    assert.match(pair.json.url, new RegExp(`^https://${DNS.replace(/\./g, "\\.")}/pair#[A-Za-z0-9_-]+$`));
    const secret = pair.json.url.split("#")[1];
    assert.equal((await rq(rp, "POST", "/pair/open", phone, { secret })).status, 403);              // Origin 없는 바꾸기 요청
    const opened = await rq(rp, "POST", "/pair/open", { ...po, "user-agent": "iPhone" }, { secret });
    assert.match(opened.json.code, /^\d{6}$/);
    assert.equal((await rq(run.port, "GET", "/api/phone", pc)).json.pairing.code, opened.json.code);   // 컴퓨터에도 같은 숫자
    assert.equal((await rq(rp, "POST", "/pair/wait", po, { secret })).json.state, "waiting");
    assert.equal((await rq(rp, "POST", "/api/phone/answer", po, { ok: true })).status, 401);        // 휴대폰이 스스로 "맞아요"를 못 누른다
    await rq(run.port, "POST", "/api/phone/answer", pc, { ok: true });
    const got = await rq(rp, "POST", "/pair/wait", po, { secret });
    const setCookie = String(got.headers["set-cookie"]);
    assert.match(setCookie, /^dure_device=[A-Za-z0-9_-]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=2592000$/);
    const dev = { ...po, cookie: setCookie.split(";")[0] };

    // 되는 일 · 안 되는 일
    assert.equal((await rq(rp, "GET", "/api/health", dev)).status, 200);
    assert.equal((await rq(rp, "GET", "/api/settings", dev)).status, 200);
    assert.equal((await rq(rp, "GET", "/api/phone/me", dev)).json.name, "iPhone");
    for (const [m, p] of [["PUT", "/api/settings"], ["GET", "/api/folders"], ["POST", "/api/folders"], ["POST", "/api/folders/pick"], ["GET", "/api/phone"], ["POST", "/api/phone/pair"], ["DELETE", "/api/phone/devices"], ["POST", "/api/editors/open"], ["GET", "/api/secrets"], ["POST", "/api/agents"]])
      assert.equal((await rq(rp, m, p, dev, m === "GET" ? undefined : {})).status, 403, `${m} ${p}`);

    // WebSocket: 짝지은 기기만, 대화 열기 · 닫기 같은 일은 거절
    const wsUrl = `ws://127.0.0.1:${rp}/ws`;
    const bad = await new Promise<boolean>((done) => { const w = new WebSocket(wsUrl, { headers: { ...po } }); w.once("open", () => { w.close(); done(true); }); w.once("error", () => done(false)); w.once("unexpected-response", () => done(false)); });
    assert.equal(bad, false);
    const msgs: any[] = [];
    const w = new WebSocket(wsUrl, { headers: dev });
    w.on("message", (m) => msgs.push(JSON.parse(String(m))));
    await new Promise((r) => w.once("open", r));
    w.send(JSON.stringify({ t: "open", paneId: "p1", agent: "claude", folder: "~/에이전트작업" }));
    w.send(JSON.stringify({ t: "close", paneId: "p1" }));
    for (let i = 0; i < 50 && msgs.filter((x) => x.t === "error").length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(msgs[0].type, "hello"); assert.equal(msgs[0].remote, true);
    assert.equal(msgs.filter((x) => x.t === "error" && /휴대폰에서는/.test(x.message)).length, 2);
    w.close();

    // 컴퓨터에서 끊으면 바로 못 들어온다
    const list = (await rq(run.port, "GET", "/api/phone", pc)).json.devices;
    assert.equal(list.length, 1); assert.equal(list[0].name, "iPhone");
    await rq(run.port, "DELETE", `/api/phone/devices/${list[0].id}`, pc);
    assert.equal((await rq(rp, "GET", "/api/health", dev)).status, 401);

    // 끄면 입구를 닫고, 두레가 켠 serve만 끈다
    await rq(run.port, "POST", "/api/phone/off", pc);
    assert.equal(fake.proxy(), "");
    await assert.rejects(rq(rp, "GET", "/", phone));
  } finally { await run.close(); }
});

test("휴대폰 입구: Funnel이 켜져 있으면 켜지 않는다 · 다른 serve를 덮지 않는다", async () => {
  const root = tmp("dure-funnel-");
  const home = join(root, "home"), dataDir = join(root, "data"), web = join(root, "web");
  mkdirSync(home, { recursive: true }); mkdirSync(web); writeFileSync(join(web, "index.html"), "ok");
  mkdirSync(dataDir); writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ lang: "ko" }));
  const funnel = fakeTailscale({ funnel: true });
  const run = await startServer({ port: 0, token: "t-funnel", webDir: web, homeDir: home, dataDir, pathEnv: SYS_PATH, phonePort: 0, tailscale: funnel.run });
  const pc = { cookie: "dure_token=t-funnel", origin: `http://127.0.0.1:${run.port}` };
  try {
    const r = await rq(run.port, "POST", "/api/phone/on", pc);
    assert.equal(r.status, 409); assert.match(r.json.error, /Funnel/);
    assert.equal(funnel.calls.some((a) => a[0] === "serve" && a.includes("--bg")), false);
    assert.equal((await rq(run.port, "GET", "/api/phone", pc)).json.on, false);
  } finally { await run.close(); }
  // tailscale이 없으면 준비 안 됨
  const run2 = await startServer({ port: 0, token: "t-none", webDir: web, homeDir: home, dataDir, pathEnv: SYS_PATH, phonePort: 0, tailscale: null });
  try {
    const pc2 = { cookie: "dure_token=t-none", origin: `http://127.0.0.1:${run2.port}` };
    assert.equal((await rq(run2.port, "GET", "/api/phone", pc2)).json.tailscale.installed, false);
    assert.equal((await rq(run2.port, "POST", "/api/phone/on", pc2)).status, 409);
  } finally { await run2.close(); }
});

test("휴대폰에서 권한: 위험은 sure가 있어야 · 항상 허용은 무시 · 기록에 휴대폰에서", async () => {
  const { chmodSync, existsSync } = await import("node:fs");
  const root = tmp("dure-rperm-");
  const home = join(root, "home"), dataDir = join(root, "data"), web = join(root, "web"), bin = join(root, "bin");
  mkdirSync(join(home, "빵집"), { recursive: true }); mkdirSync(web); mkdirSync(bin); writeFileSync(join(web, "index.html"), "ok");
  mkdirSync(dataDir); writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ lang: "ko" }));
  const fakeClaude = join(import.meta.dirname, "fake-agents", "fake-claude.ts");
  fakeNode(bin, "claude", fakeClaude);
  const run = await startServer({ port: 0, token: "t-rp", webDir: web, homeDir: home, dataDir, pathEnv: bin, phonePort: 0, tailscale: fakeTailscale().run, certCheck: async () => true });
  const pc = { cookie: "dure_token=t-rp", origin: `http://127.0.0.1:${run.port}` };
  const po = { host: DNS, "tailscale-user-login": LOGIN, origin: `https://${DNS}` };
  const sockets: WebSocket[] = [];
  const client = async (url: string, headers: Record<string, string>) => {
    const ws = new WebSocket(url, { headers }); sockets.push(ws);
    const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok, fail) => { ws.once("open", ok); ws.once("error", fail); });
    const until = async (pred: (m: any) => boolean) => {
      for (let i = 0; i < 250; i++) { const k = got.findIndex(pred); if (k >= 0) return got.splice(k, 1)[0]; await new Promise((r) => setTimeout(r, 20)); }
      throw new Error("안 옴 " + JSON.stringify(got.slice(-5)));
    };
    return { send: (o: unknown) => ws.send(JSON.stringify(o)), until };
  };
  try {
    const rp = (await rq(run.port, "POST", "/api/phone/on", pc)).json.port;
    const secret = (await rq(run.port, "POST", "/api/phone/pair", pc)).json.url.split("#")[1];
    await rq(rp, "POST", "/pair/open", po, { secret });
    await rq(run.port, "POST", "/api/phone/answer", pc, { ok: true });
    const cookie = String((await rq(rp, "POST", "/pair/wait", po, { secret })).headers["set-cookie"]).split(";")[0];

    const desk = await client(`ws://127.0.0.1:${run.port}/ws`, pc);
    desk.send({ t: "open", paneId: "p1", agent: "claude", folder: "~/빵집" });
    await desk.until((m) => m.t === "opened");
    const ph = await client(`ws://127.0.0.1:${rp}/ws`, { ...po, cookie });
    // 휴대폰에서 부탁 → 위험한 일을 묻는다
    ph.send({ t: "send", paneId: "p1", text: "dist 지워줘" });
    assert.equal((await ph.until((m) => m.e?.type === "you")).e.via, "phone");
    const p = (await ph.until((m) => m.e?.type === "permission")).e;
    assert.equal(p.level, "danger");
    ph.send({ t: "permission", paneId: "p1", id: p.id, allow: true });
    assert.match((await ph.until((m) => m.t === "error")).message, /한 번 더/);
    ph.send({ t: "permission", paneId: "p1", id: p.id, allow: true, sure: true });
    const done = (await ph.until((m) => m.e?.type === "permission-done")).e;
    assert.equal(done.allow, true); assert.equal(done.via, "phone");
    await ph.until((m) => m.e?.type === "status" && m.e.status === "done");
    // 주의 단계: 휴대폰이 "항상 허용"을 보내도 기억하지 않는다
    ph.send({ t: "send", paneId: "p1", text: "설치해줘" });
    const p2 = (await ph.until((m) => m.e?.type === "permission")).e;
    assert.equal(p2.level, "caution");
    ph.send({ t: "permission", paneId: "p1", id: p2.id, allow: true, always: true });
    await ph.until((m) => m.e?.type === "permission-done");
    assert.equal(existsSync(join(dataDir, "allow.json")) && readFileSync(join(dataDir, "allow.json"), "utf8").includes("npm"), false);
    // 기기 목록에 마지막 한 일
    assert.match((await rq(run.port, "GET", "/api/phone", pc)).json.devices[0].lastAction, /^허용: /);
  } finally { sockets.forEach((s) => s.close()); await run.close(); }
});

test("휴대폰: 인증서가 준비된 뒤에만 QR (준비 중 · 실패 · 다시 시도)", async () => {
  const root = tmp("dure-cert-");
  const home = join(root, "home"), dataDir = join(root, "data"), web = join(root, "web");
  mkdirSync(join(home, "에이전트작업"), { recursive: true }); mkdirSync(web); writeFileSync(join(web, "index.html"), "ok");
  mkdirSync(dataDir); writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ lang: "ko" }));
  const asked: string[][] = [];
  let answer!: (ok: boolean) => void;
  const certCheck = (dns: string, ip: string) => { asked.push([dns, ip]); return new Promise<boolean>((r) => (answer = r)); };
  const run = await startServer({ port: 0, token: "t-cert", webDir: web, homeDir: home, dataDir, pathEnv: SYS_PATH, phonePort: 0, tailscale: fakeTailscale().run, certCheck });
  const pc = { cookie: "dure_token=t-cert", origin: `http://127.0.0.1:${run.port}` };
  const tick = () => new Promise((r) => setImmediate(r));
  try {
    assert.equal((await rq(run.port, "GET", "/api/phone", pc)).json.cert, null);           // 꺼져 있으면 없음
    assert.equal((await rq(run.port, "POST", "/api/phone/on", pc)).json.cert, "checking");
    assert.deepEqual(asked, [[DNS, "100.64.0.7"]]);                                          // 내 Tailscale IPv4로 확인
    assert.equal((await rq(run.port, "POST", "/api/phone/pair", pc)).status, 409);           // 준비 중엔 QR 없음
    answer(false); await tick();
    assert.equal((await rq(run.port, "GET", "/api/phone", pc)).json.cert, "failed");
    assert.equal((await rq(run.port, "POST", "/api/phone/pair", pc)).status, 409);
    assert.equal((await rq(run.port, "POST", "/api/phone/cert", pc)).json.cert, "checking"); // 다시 시도
    assert.equal(asked.length, 2);
    answer(true); await tick();
    assert.equal((await rq(run.port, "GET", "/api/phone", pc)).json.cert, "ready");
    assert.equal((await rq(run.port, "POST", "/api/phone/pair", pc)).status, 200);
    // 끄고 다시 켜면 다시 확인한다
    await rq(run.port, "POST", "/api/phone/off", pc);
    assert.equal((await rq(run.port, "POST", "/api/phone/on", pc)).json.cert, "checking");
    assert.equal(asked.length, 3);
  } finally { await run.close(); rmSync(root, { recursive: true, force: true }); }
});

test("휴대폰: 인증서 확인은 올바른 https가 아니면 false (열쇠 파일 없이)", async () => {
  const srv = createNetServer((c) => c.end("HTTP/1.1 200 OK\r\n\r\n")).listen(0, "127.0.0.1");   // https가 아닌 곳
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as { port: number }).port;
  try {
    assert.equal(await certOk("my-mac.tail-test.ts.net", "127.0.0.1", 3000, port), false);
  } finally { srv.close(); }
});
