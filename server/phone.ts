// 휴대폰 연결
// - 기기: 짝지은 휴대폰 목록. 열쇠는 지문(SHA-256)만 devices.json(600)에 남긴다. 30일 안 쓰면 끊는다
// - 짝짓기: QR 안의 1회용 값(5분) → 휴대폰과 컴퓨터에 같은 6자리 → 컴퓨터에서 "맞아요"
// - Tailscale: 상태 읽기, serve 켜고 끄기 (셸 없이, 두레가 켠 설정만 끈다, Funnel이면 거절)
// - 웹 푸시: VAPID(ES256) + aes128gcm 암호화 (RFC 8291 · 8292). 알림에는 개수와 이름만
import { createECDH, createHash, createHmac, createPrivateKey, createCipheriv, generateKeyPairSync, randomBytes, randomInt, sign, timingSafeEqual, type KeyObject } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import { which } from "./agents/discover.ts";
import { t } from "./i18n.ts";

export const DEVICE_COOKIE = "dure_device";
export const DAY = 24 * 60 * 60 * 1000;
const IDLE_LIMIT = 30 * DAY;
const PAIR_TTL = 5 * 60 * 1000;
const PAIR_WRONG_LIMIT = 5;

export class PhoneError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

export interface PushSub { endpoint: string; p256dh: string; auth: string }
export interface Device { id: string; name: string; hash: string; created: number; lastSeen: number; lastAction?: string; push?: PushSub }
export interface DeviceView { id: string; name: string; created: number; lastSeen: number; lastAction?: string; push: boolean }

const b64u = (b: Buffer) => b.toString("base64url");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** 휴대폰 이름: User-Agent에서 대략만 (기기 목록에 보이는 이름) */
export function deviceName(ua: string): string {
  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return "Android";
  return t("휴대폰");
}

export function deviceCookie(token: string, maxAgeMs = IDLE_LIMIT): string {
  return `${DEVICE_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
}

/* ---------------- Tailscale ---------------- */
export type TsRun = (args: string[]) => Promise<{ code: number; stdout: string }>;
export interface TsState { installed: boolean; running: boolean; loggedIn: boolean; https: boolean; dnsName: string; ip: string; login: string }

const MAC_TS = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
export async function findTailscale(pathEnv: string): Promise<string | null> {
  return (await which("tailscale", pathEnv)) ?? (process.platform === "darwin" && existsSync(MAC_TS) ? MAC_TS : null);
}
export function tsRunner(bin: string): TsRun {
  return (args) => new Promise((done) => execFile(bin, args, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
    done({ code: err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0, stdout: String(stdout ?? "") })));
}

export async function tsState(run: TsRun | null): Promise<TsState> {
  const none: TsState = { installed: !!run, running: false, loggedIn: false, https: false, dnsName: "", ip: "", login: "" };
  if (!run) return none;
  const r = await run(["status", "--json"]);
  let d: any; try { d = JSON.parse(r.stdout); } catch { return none; }
  const state = String(d?.BackendState ?? "");
  const self = d?.Self ?? {};
  const login = String(d?.User?.[String(self.UserID)]?.LoginName ?? "");
  return {
    installed: true,
    running: state === "Running",
    loggedIn: state === "Running" || state === "Starting",
    https: Array.isArray(d?.CertDomains) && d.CertDomains.length > 0,
    dnsName: String(self.DNSName ?? "").replace(/\.$/, ""),
    ip: (Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : []).map(String).find((a: string) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? "",
    login,
  };
}

/** serve 설정에서 https 443이 누구 것인지 */
async function serveConfig(run: TsRun): Promise<any> {
  const r = await run(["serve", "status", "--json"]);
  try { return JSON.parse(r.stdout || "{}") ?? {}; } catch { return {}; }
}
const ourProxy = (port: number) => `http://127.0.0.1:${port}`;

export async function serveOn(run: TsRun, dnsName: string, port: number): Promise<void> {
  const cfg = await serveConfig(run);
  const key = `${dnsName}:443`;
  if (cfg?.AllowFunnel?.[key]) throw new PhoneError(409, t("Tailscale Funnel이 켜져 있어요. 인터넷 전체에 열리므로 휴대폰 연결을 켜지 않았어요. Funnel을 끈 뒤 다시 켜 주세요."));
  const handler = cfg?.Web?.[key]?.Handlers?.["/"];
  const used = !!cfg?.TCP?.["443"];
  if (used && handler?.Proxy !== ourProxy(port)) throw new PhoneError(409, t("이 컴퓨터의 Tailscale이 https 주소를 이미 다른 데 쓰고 있어요. 그 설정을 끈 뒤 다시 켜 주세요."));
  if (handler?.Proxy === ourProxy(port)) return;
  const r = await run(["serve", "--bg", "--https=443", ourProxy(port)]);
  if (r.code !== 0) throw new PhoneError(502, t("Tailscale 연결을 켜지 못했어요. Tailscale 관리 화면에서 HTTPS 인증서를 켰는지 확인해 주세요."));
}

/** 두레가 켠 설정일 때만 끈다 */
export async function serveOff(run: TsRun, dnsName: string, port: number): Promise<void> {
  const cfg = await serveConfig(run);
  if (cfg?.Web?.[`${dnsName}:443`]?.Handlers?.["/"]?.Proxy !== ourProxy(port)) return;
  await run(["serve", "--https=443", "off"]);
}

/** 휴대폰 주소의 인증서가 준비됐는지: 내 Tailscale IP로 그 이름에 https로 접속해 본다.
 *  인증서가 올바를 때만 true (Tailscale은 첫 접속 때 인증서를 받으므로 이 접속이 받기를 시작시키기도 한다). 열쇠 파일은 만들지 않는다 */
export function certOk(dnsName: string, ip: string, timeoutMs = 10_000, port = 443): Promise<boolean> {
  return new Promise((done) => {
    const lookup = ip ? ((_h: string, o: any, cb: any) => (o?.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4))) : undefined;
    const req = httpsRequest({ host: dnsName, port, path: "/", method: "HEAD", timeout: timeoutMs, lookup: lookup as any }, (res) => { res.resume(); done(true); });
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(false));
    req.end();
  });
}
/** 준비될 때까지 몇 초마다 다시 본다. limitMs 안에 안 되면 false */
export async function waitCert(dnsName: string, ip: string, limitMs = 60_000, gapMs = 3_000): Promise<boolean> {
  const end = Date.now() + limitMs;
  for (;;) {
    if (await certOk(dnsName, ip)) return true;
    if (Date.now() + gapMs >= end) return false;
    await new Promise((r) => setTimeout(r, gapMs));
  }
}

/* ---------------- 웹 푸시 (RFC 8291 aes128gcm, RFC 8292 VAPID) ---------------- */
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number) => {
  const prk = createHmac("sha256", salt).update(ikm).digest();
  return createHmac("sha256", prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
};

/** 받는 쪽 공개키(p256dh)와 auth로 내용을 암호화한다. 시험에서 풀어 볼 수 있게 보내는 쪽 키·salt를 받을 수 있다 */
export function encryptPush(body: Buffer, p256dh: string, auth: string, fixed?: { ecdh: ReturnType<typeof createECDH>; salt: Buffer }): Buffer {
  const uaPub = Buffer.from(p256dh, "base64url"), authSecret = Buffer.from(auth, "base64url");
  if (uaPub.length !== 65 || authSecret.length !== 16) throw new PhoneError(400, t("알림 구독 정보가 맞지 않아요."));
  const ecdh = fixed?.ecdh ?? createECDH("prime256v1");
  if (!fixed) ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPub);
  const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub]), 32);
  const salt = fixed?.salt ?? randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const enc = Buffer.concat([c.update(Buffer.concat([body, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPub.length;
  return Buffer.concat([head, asPub, enc]);
}

/** 알림을 보낼 수 있는 곳 (브라우저 회사의 푸시 서버만. 다른 주소로 요청을 보내게 만들 수 없게) */
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^android\.googleapis\.com$/];
export function validSub(x: unknown): PushSub | null {
  const s = x as any;
  if (!s || typeof s.endpoint !== "string" || s.endpoint.length > 1024) return null;
  let u: URL; try { u = new URL(s.endpoint); } catch { return null; }
  if (u.protocol !== "https:" || u.port || !PUSH_HOSTS.some((h) => h.test(u.hostname))) return null;
  const p256dh = s.keys?.p256dh, auth = s.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (Buffer.from(p256dh, "base64url").length !== 65 || Buffer.from(auth, "base64url").length !== 16) return null;
  return { endpoint: s.endpoint, p256dh, auth };
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: Buffer }) => Promise<{ status: number }>;

/* ---------------- 기기 · 짝짓기 ---------------- */
interface Pairing { secret: string; code: string; expires: number; wrong: number; name?: string; opened: boolean; answer?: "ok" | "no"; token?: string }

export class Phone {
  readonly dir: string;
  private devices: Device[] = [];
  private on = false;   // 휴대폰 연결을 켜 두었는지 (두레를 다시 켜면 되살린다)
  private loaded = false;
  private pairing?: Pairing;
  private vapid?: { publicKey: string; key: KeyObject };
  private lastSave = 0;
  now: () => number;
  fetchImpl: FetchLike;

  constructor(dir: string, opts: { now?: () => number; fetchImpl?: FetchLike } = {}) {
    this.dir = dir;
    this.now = opts.now ?? Date.now;
    this.fetchImpl = opts.fetchImpl ?? (async (url, init) => { const r = await fetch(url, init as any); return { status: r.status }; });
  }

  private get file() { return join(this.dir, "devices.json"); }
  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8"));
      this.devices = Array.isArray(raw?.devices) ? raw.devices.filter((d: any) => d && typeof d.id === "string" && typeof d.hash === "string") : [];
      this.on = raw?.on === true;
    } catch { this.devices = []; }
  }
  private async save() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.file + ".tmp";
    await writeFile(tmp, JSON.stringify({ on: this.on, devices: this.devices }, null, 2), { mode: 0o600 });
    await rename(tmp, this.file);
    this.lastSave = this.now();
  }
  private async prune() {
    await this.load();
    const n = this.devices.length;
    this.devices = this.devices.filter((d) => this.now() - d.lastSeen < IDLE_LIMIT);
    if (this.devices.length !== n) await this.save();
  }

  async isOn() { await this.load(); return this.on; }
  async setOn(v: boolean) { await this.load(); if (this.on !== v) { this.on = v; await this.save(); } }

  async list(): Promise<DeviceView[]> {
    await this.prune();
    return this.devices.map((d) => ({ id: d.id, name: d.name, created: d.created, lastSeen: d.lastSeen, lastAction: d.lastAction, push: !!d.push }));
  }
  async remove(id: string) { await this.load(); this.devices = this.devices.filter((d) => d.id !== id); await this.save(); }
  async removeAll() { await this.load(); this.devices = []; this.pairing = undefined; await this.save(); }

  /** 기기 열쇠로 기기를 찾는다 (없거나 30일 지났으면 null) */
  async auth(token: string | undefined): Promise<Device | null> {
    if (!token || token.length > 100) return null;
    await this.prune();
    const h = sha(token);
    const d = this.devices.find((x) => same(x.hash, h));
    if (!d) return null;
    d.lastSeen = this.now();
    if (this.now() - this.lastSave > 60_000) await this.save();
    return d;
  }
  async did(id: string, action: string) {
    await this.load();
    const d = this.devices.find((x) => x.id === id); if (!d) return;
    d.lastAction = action.slice(0, 120); await this.save();
  }

  /* 짝짓기: 컴퓨터가 시작 → 휴대폰이 열기(숫자) → 컴퓨터가 답 → 휴대폰이 열쇠 받기 */
  startPairing(): { secret: string; expires: number } {
    this.pairing = { secret: b64u(randomBytes(24)), code: String(randomInt(0, 1_000_000)).padStart(6, "0"), expires: this.now() + PAIR_TTL, wrong: 0, opened: false };
    return { secret: this.pairing.secret, expires: this.pairing.expires };
  }
  cancelPairing() { this.pairing = undefined; }
  private live(): Pairing | undefined {
    if (this.pairing && this.now() > this.pairing.expires && !this.pairing.token) this.pairing = undefined;
    return this.pairing;
  }
  /** 컴퓨터 화면에 보일 짝짓기 상태 */
  pairingView(): { state: "none" | "waiting" | "check"; expires?: number; code?: string; name?: string } {
    const p = this.live();
    if (!p || p.answer) return { state: "none" };
    return p.opened ? { state: "check", code: p.code, name: p.name, expires: p.expires } : { state: "waiting", expires: p.expires };
  }
  private check(secret: unknown): Pairing {
    const p = this.live();
    if (!p) throw new PhoneError(410, t("이 QR은 쓸 수 없어요. 시간이 지났거나 이미 썼어요."));
    if (typeof secret !== "string" || !same(secret, p.secret)) {
      if (++p.wrong >= PAIR_WRONG_LIMIT) this.pairing = undefined;
      throw new PhoneError(403, t("이 QR은 쓸 수 없어요. 시간이 지났거나 이미 썼어요."));
    }
    return p;
  }
  /** 휴대폰이 QR을 열었다: 같은 숫자를 돌려준다 (한 휴대폰만) */
  phoneOpen(secret: unknown, ua: string): { code: string } {
    const p = this.check(secret);
    if (p.opened || p.answer) throw new PhoneError(409, t("이 QR은 이미 다른 휴대폰이 열었어요. 컴퓨터에서 새 QR을 띄워 주세요."));
    p.opened = true; p.name = deviceName(ua);
    return { code: p.code };
  }
  /** 컴퓨터에서 "맞아요" / "아니에요" */
  async answer(ok: boolean): Promise<void> {
    const p = this.live();
    if (!p || !p.opened || p.answer) throw new PhoneError(409, t("확인할 페어링이 없어요."));
    if (!ok) { p.answer = "no"; return; }
    await this.load();
    const token = b64u(randomBytes(32));
    const now = this.now();
    this.devices.push({ id: b64u(randomBytes(9)), name: p.name ?? t("휴대폰"), hash: sha(token), created: now, lastSeen: now });
    await this.save();
    p.answer = "ok"; p.token = token;
  }
  /** 휴대폰이 기다린다: 맞으면 열쇠를 한 번만 넘기고 짝짓기를 끝낸다 */
  phoneWait(secret: unknown): { state: "waiting" | "no" } | { state: "ok"; token: string } {
    const p = this.check(secret);
    if (p.answer === "no") { this.pairing = undefined; return { state: "no" }; }
    if (p.answer === "ok" && p.token) { const token = p.token; this.pairing = undefined; return { state: "ok", token }; }
    return { state: "waiting" };
  }

  /* 웹 푸시 */
  async vapidKey(): Promise<string> {
    if (this.vapid) return this.vapid.publicKey;
    const f = join(this.dir, "vapid.json");
    try {
      const v = JSON.parse(await readFile(f, "utf8"));
      const key = createPrivateKey({ key: v.privateJwk, format: "jwk" });
      this.vapid = { publicKey: v.publicKey, key };
    } catch {
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
      const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
      this.vapid = { publicKey: b64u(raw), key: privateKey };
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFile(f, JSON.stringify({ publicKey: this.vapid.publicKey, privateJwk: privateKey.export({ format: "jwk" }) }), { mode: 0o600 });
    }
    return this.vapid.publicKey;
  }
  private async vapidAuth(endpoint: string): Promise<string> {
    const pub = await this.vapidKey();
    const enc = (o: unknown) => b64u(Buffer.from(JSON.stringify(o)));
    const data = `${enc({ typ: "JWT", alg: "ES256" })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(this.now() / 1000) + 12 * 3600, sub: "https://github.com/AlBe-lang/dure" })}`;
    const sig = sign("sha256", Buffer.from(data), { key: this.vapid!.key, dsaEncoding: "ieee-p1363" });
    return `vapid t=${data}.${b64u(sig)}, k=${pub}`;
  }
  async subscribe(id: string, sub: unknown) {
    const s = validSub(sub);
    if (!s) throw new PhoneError(400, t("알림 구독 정보가 맞지 않아요."));
    await this.load();
    const d = this.devices.find((x) => x.id === id); if (!d) return;
    d.push = s; await this.save();
  }
  async unsubscribe(id: string) {
    await this.load();
    const d = this.devices.find((x) => x.id === id); if (!d) return;
    delete d.push; await this.save();
  }
  /** 짝지은 휴대폰 모두에 알린다. 내용은 짧은 글 하나 (개수와 이름만) */
  async notify(title: string, body: string): Promise<number> {
    await this.prune();
    let sent = 0;
    for (const d of this.devices) {
      if (!d.push) continue;
      try {
        const payload = encryptPush(Buffer.from(JSON.stringify({ title, body })), d.push.p256dh, d.push.auth);
        const r = await this.fetchImpl(d.push.endpoint, { method: "POST", body: payload, headers: {
          "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "3600", Urgency: "high",
          Authorization: await this.vapidAuth(d.push.endpoint) } });
        if (r.status === 404 || r.status === 410) { delete d.push; await this.save(); }   // 휴대폰에서 알림을 껐음
        else if (r.status < 300) sent++;
      } catch { /* 한 기기가 안 돼도 나머지는 보낸다 */ }
    }
    return sent;
  }
}
