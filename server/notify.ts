// 메신저 알림 (텔레그램·디스코드·슬랙·카카오톡).
// - 서버가 보낸다: 브라우저를 닫아도 "끝났어요"·"확인이 필요해요"가 간다
// - 토큰·웹훅 주소는 키체인에만 (msg:<채널>). 화면에는 연결됐는지만
// - 나가는 주소는 정해 둔 곳만 허용. 보내는 내용은 "끝났다는 사실"만 (대화 내용 없음)
// - 디스코드는 웹후크(알림만) 또는 봇(답장까지). 봇이 채널을 확인하면 알림은 봇으로만 보내고 웹후크는 쉰다
import { randomBytes } from "node:crypto";
import { deleteSecret, getSecret, hasSecret, setSecret } from "./secrets.ts";
import { t } from "./i18n.ts";

export type Channel = "telegram" | "discord" | "slack" | "kakao";
export const CHANNELS: Channel[] = ["telegram", "discord", "slack", "kakao"];
const NAME = (ch: Channel): string => ch === "telegram" ? t("텔레그램") : ch === "discord" ? t("디스코드") : ch === "slack" ? t("슬랙") : t("카카오톡");

export class NotifyError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** 저장하기 전에 모양을 확인한다 (다른 주소로 새어 나가지 않게) */
export function checkValue(ch: Channel, v: string): string {
  const s = String(v ?? "").trim();
  const ok = ch === "kakao" ? /^[0-9a-f]{32}$/.test(s)
    : ch === "telegram" ? /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/.test(s)
    : ch === "discord" ? /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,100}$/.test(s)
    : /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(s);
  if (!ok) throw new NotifyError(400, ch === "kakao" ? t("REST API 키 모양이 아니에요. 카카오 개발자 앱의 'REST API 키'(32자리)를 붙여 넣어 주세요.") : ch === "telegram" ? t("봇 토큰 모양이 아니에요. BotFather가 준 '숫자:글자' 토큰을 붙여 넣어 주세요.")
    : t("{channel} 웹훅 주소 모양이 아니에요. {url} 로 시작해야 해요.", { channel: NAME(ch), url: ch === "discord" ? "https://discord.com/api/webhooks/…" : "https://hooks.slack.com/services/…" }));
  return s;
}

/** 디스코드 봇 토큰: 글자.글자.글자 */
export function checkBotToken(v: string): string {
  const s = String(v ?? "").trim();
  if (!/^[A-Za-z0-9_-]{18,40}\.[A-Za-z0-9_-]{4,12}\.[A-Za-z0-9_-]{20,80}$/.test(s)) throw new NotifyError(400, t("디스코드 봇 토큰 모양이 아니에요. 개발자 페이지의 Bot에서 Reset Token으로 받은 토큰을 붙여 넣어 주세요."));
  return s;
}
/** 봇을 내 서버에 추가하는 링크: 채널 보기 · 메시지 보내기 · 링크 첨부 · 지난 메시지 읽기만 */
export const DISCORD_PERMS = 1024 + 2048 + 16384 + 65536;
export const discordInvite = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&scope=bot&permissions=${DISCORD_PERMS}`;

/** 나가는 요청은 정해 둔 곳만 */
export function allowedUrl(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.protocol !== "https:") return false;
    return x.hostname === "api.telegram.org" || (x.hostname === "kauth.kakao.com" && x.pathname === "/oauth/token") || (x.hostname === "kapi.kakao.com" && x.pathname.startsWith("/v2/api/talk/memo/")) || ((x.hostname === "discord.com" || x.hostname === "discordapp.com") && x.pathname.startsWith("/api/webhooks/")) || (x.hostname === "discord.com" && x.pathname.startsWith("/api/v10/"))
      || (x.hostname === "hooks.slack.com" && x.pathname.startsWith("/services/"));
  } catch { return false; }
}

type Fetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export class Notifier {
  private pathEnv: string;
  private fetchImpl: Fetch;
  constructor(pathEnv: string, fetchImpl?: Fetch) { this.pathEnv = pathEnv; this.fetchImpl = fetchImpl ?? (globalThis.fetch as unknown as Fetch); }

  /** 보낸 뒤 (답장으로 이어서 하기가 메시지 번호 ↔ 대화를 기억한다) */
  onSent: ((ch: Channel, note: Note, res: any) => void)[] = [];
  /** 텔레그램 알림에 더할 것 (허용·거부 단추, 위험 안내 한 줄) */
  telegramExtra?: (note: Note) => TelegramExtra | undefined;
  /** 디스코드 봇 알림에 더할 것 (같은 것, 디스코드 단추 모양) */
  discordExtra?: (note: Note) => DiscordExtra | undefined;

  private async req(url: string, body?: unknown, method = "POST", opt: { form?: Record<string, string>; bearer?: string; bot?: string; timeoutMs?: number } = {}) {
    if (!allowedUrl(url)) throw new NotifyError(400, t("허용되지 않은 주소예요."));
    const headers: Record<string, string> = opt.form ? { "content-type": "application/x-www-form-urlencoded;charset=utf-8" } : body ? { "content-type": "application/json" } : {};
    if (opt.bearer) headers.authorization = `Bearer ${opt.bearer}`;
    if (opt.bot) headers.authorization = `Bot ${opt.bot}`;
    const r = await this.fetchImpl(url, { method, headers, body: opt.form ? new URLSearchParams(opt.form).toString() : body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(opt.timeoutMs ?? 10_000) });
    let j: any = null; try { j = await r.json(); } catch { /* 웹훅은 빈 답 */ }
    return { ok: r.ok, status: r.status, json: j };
  }

  async status(): Promise<Record<Channel, boolean>> {
    const out = {} as Record<Channel, boolean>;
    for (const ch of CHANNELS) out[ch] = ch === "kakao" ? await hasSecret("msg:kakao-refresh", this.pathEnv).catch(() => false)
      : ch === "discord" ? await hasSecret("msg:discord", this.pathEnv).catch(() => false) || await this.discordBotReady()
      : await hasSecret(`msg:${ch}`, this.pathEnv).catch(() => false) && (ch !== "telegram" || await hasSecret("msg:telegram-chat", this.pathEnv).catch(() => false));
    return out;
  }
  /** 디스코드 봇이 알림 채널까지 확인했나 (그러면 알림은 봇으로) */
  private async discordBotReady(): Promise<boolean> {
    return await hasSecret("msg:discord-bot", this.pathEnv).catch(() => false) && await hasSecret("msg:discord-channel", this.pathEnv).catch(() => false);
  }

  // ---------- 디스코드 봇 (답장까지) ----------
  /** 토큰을 확인해 넣는다. Message Content를 켜지 않았으면 넣지 않고 알려 준다 */
  async connectDiscordBot(value: string): Promise<void> {
    const v = checkBotToken(value);
    const me = await this.req("https://discord.com/api/v10/users/@me", undefined, "GET", { bot: v }).catch(() => null);
    if (!me || !me.ok || !me.json?.id) throw new NotifyError(400, t("디스코드가 이 토큰을 받지 않았어요. Reset Token으로 새 토큰을 받아 다시 붙여 넣어 주세요."));
    const app = await this.req("https://discord.com/api/v10/applications/@me", undefined, "GET", { bot: v }).catch(() => null);
    const flags = Number(app?.json?.flags) || 0;
    if (!app?.ok || !(flags & ((1 << 18) | (1 << 19)))) throw new NotifyError(400, t("개발자 페이지의 Bot에서 Message Content Intent를 켜고 Save Changes를 누른 뒤 다시 연결해 주세요."));
    for (const n of ["msg:discord-channel", "msg:discord-user", "msg:discord-channel-name"]) await deleteSecret(n, this.pathEnv);   // 새 봇이면 채널·계정은 다시 확인
    await setSecret("msg:discord-bot", v, this.pathEnv);
    await setSecret("msg:discord-bot-me", JSON.stringify({ id: String(app.json.id ?? me.json.id), name: String(me.json.username ?? "") }), this.pathEnv);
  }
  async disconnectDiscordBot(): Promise<void> {
    for (const n of ["msg:discord-bot", "msg:discord-bot-me", "msg:discord-channel", "msg:discord-channel-name", "msg:discord-user"]) await deleteSecret(n, this.pathEnv);
  }
  /** 화면에 보일 것: 봇 이름 · 추가 링크 · 알림 채널 이름 (토큰은 돌려주지 않는다). guilds를 물으면 봇이 들어간 서버 수도 */
  async discordBotInfo(guilds = false): Promise<{ connected: boolean; webhook: boolean; name?: string; invite?: string; channel?: string; verified?: boolean; guilds?: number }> {
    const webhook = await hasSecret("msg:discord", this.pathEnv).catch(() => false);   // 웹후크(알림만)도 있는지
    const raw = await getSecret("msg:discord-bot-me", this.pathEnv).catch(() => null);
    if (!raw || !(await hasSecret("msg:discord-bot", this.pathEnv).catch(() => false))) return { connected: false, webhook };
    let me: { id?: string; name?: string } = {}; try { me = JSON.parse(raw); } catch { /* 이름 없이 */ }
    const out: Awaited<ReturnType<Notifier["discordBotInfo"]>> = { connected: true, webhook, name: me.name, invite: me.id ? discordInvite(me.id) : undefined,
      verified: await this.discordBotReady() && await hasSecret("msg:discord-user", this.pathEnv).catch(() => false),
      channel: (await getSecret("msg:discord-channel-name", this.pathEnv).catch(() => null)) ?? undefined };
    if (guilds) { const r = await this.discord("GET", "/users/@me/guilds").catch(() => null); out.guilds = r?.ok && Array.isArray(r.json) ? r.json.length : 0; }
    return out;
  }
  /** 디스코드 봇 API 한 번 (답장 받기 · 보내기). 토큰은 밖으로 내보내지 않는다 */
  async discord(method: "GET" | "POST" | "PATCH", path: string, body?: unknown, timeoutMs = 10_000): Promise<{ ok: boolean; status: number; json: any }> {
    if (!/^\/[A-Za-z0-9@/._-]{1,700}$/.test(path) || path.includes("..")) throw new NotifyError(400, t("허용되지 않은 주소예요."));
    const key = await getSecret("msg:discord-bot", this.pathEnv);
    if (!key) throw new NotifyError(400, t("{channel}가 연결돼 있지 않아요.", { channel: NAME("discord") }));
    return this.req(`https://discord.com/api/v10${path}`, body, method, { bot: key, timeoutMs });
  }

  /** 연결: 값을 확인해 키체인에 넣는다. 텔레그램은 내 대화방 번호도 찾는다 (봇에게 먼저 말을 걸어야 함) */
  async connect(ch: Channel, value: string, secret = ""): Promise<void> {
    const v = checkValue(ch, value);
    if (ch === "kakao") {   // 카카오 앱에 클라이언트 시크릿이 켜져 있으면(새 앱 기본값) 함께 받는다
      const sc = String(secret ?? "").trim();
      if (sc && !/^[A-Za-z0-9]{20,64}$/.test(sc)) throw new NotifyError(400, t("클라이언트 시크릿 모양이 아니에요. REST API 키 수정 화면의 '카카오 로그인' 코드를 붙여 넣어 주세요."));
      await setSecret("msg:kakao-key", v, this.pathEnv);
      if (sc) await setSecret("msg:kakao-secret", sc, this.pathEnv); else await deleteSecret("msg:kakao-secret", this.pathEnv);
      return;
    }   // 로그인은 kakaoLoginUrl → 돌아온 뒤 kakaoCallback
    if (ch === "telegram") {
      const r = await this.req(`https://api.telegram.org/bot${v}/getUpdates`, undefined, "GET").catch(() => null);
      if (!r || !r.ok) throw new NotifyError(400, t("텔레그램이 이 토큰을 받지 않았어요. 토큰을 다시 확인해 주세요."));
      const chat = [...(r.json?.result ?? [])].reverse().map((u: any) => u.message?.chat?.id ?? u.my_chat_member?.chat?.id).find((id: unknown) => id !== undefined);
      await setSecret("msg:telegram", v, this.pathEnv);
      if (chat === undefined) throw new NotifyError(409, t("토큰은 저장했어요. 이제 텔레그램에서 내 봇에게 아무 말이나 한 번 보낸 뒤 다시 '연결하기'를 눌러 주세요."));
      await setSecret("msg:telegram-chat", String(chat), this.pathEnv);
      return;
    }
    await setSecret(`msg:${ch}`, v, this.pathEnv);
  }

  async disconnect(ch: Channel): Promise<void> {
    await deleteSecret(`msg:${ch}`, this.pathEnv);
    if (ch === "telegram") for (const n of ["msg:telegram-chat", "msg:telegram-user"]) await deleteSecret(n, this.pathEnv);
    if (ch === "kakao") for (const n of ["msg:kakao-key", "msg:kakao-secret", "msg:kakao-refresh", "msg:kakao-exp"]) await deleteSecret(n, this.pathEnv);
  }

  /** 한 채널로 보내기. 메신저마다 모양만 다르고 내용은 같다. 실패하면 이유를 던진다 */
  async send(ch: Channel, note: Note): Promise<void> {
    if (ch === "kakao") return this.sendKakao(note);
    if (ch === "discord" && await this.discordBotReady()) {   // 봇이 확인한 채널로 (웹후크는 쉰다)
      const chan = await getSecret("msg:discord-channel", this.pathEnv);
      const r = await this.discord("POST", `/channels/${chan}/messages`, discordBody(note, this.discordExtra?.(note) ?? {}));
      if (!r.ok) throw new NotifyError(502, t("{channel}로 보내지 못했어요 (응답 {status}).", { channel: NAME(ch), status: r.status }));
      for (const f of this.onSent) f(ch, note, r.json);
      return;
    }
    const key = await getSecret(`msg:${ch}`, this.pathEnv);
    if (!key) throw new NotifyError(400, t("{channel}가 연결돼 있지 않아요.", { channel: NAME(ch) }));
    let r;
    if (ch === "telegram") {
      const chat = await getSecret("msg:telegram-chat", this.pathEnv);
      if (!chat) throw new NotifyError(400, t("텔레그램 대화방을 아직 찾지 못했어요. 봇에게 말을 건 뒤 다시 연결해 주세요."));
      r = await this.req(`https://api.telegram.org/bot${key}/sendMessage`, { chat_id: chat, ...telegramBody(note, this.telegramExtra?.(note)) });
    } else if (ch === "discord") r = await this.req(key, discordBody(note));
    else r = await this.req(key, slackBody(note));
    if (!r.ok) throw new NotifyError(502, t("{channel}로 보내지 못했어요 (응답 {status}).", { channel: NAME(ch), status: r.status }));
    for (const f of this.onSent) f(ch, note, r.json);
  }

  /** 텔레그램 봇 API 한 번 (답장 받기). 토큰은 밖으로 내보내지 않는다 */
  async telegram(method: string, body: Record<string, unknown>, timeoutMs = 10_000): Promise<{ ok: boolean; status: number; json: any }> {
    if (!/^[A-Za-z]{3,40}$/.test(method)) throw new NotifyError(400, t("허용되지 않은 주소예요."));
    const key = await getSecret("msg:telegram", this.pathEnv);
    if (!key) throw new NotifyError(400, t("{channel}가 연결돼 있지 않아요.", { channel: NAME("telegram") }));
    return this.req(`https://api.telegram.org/bot${key}/${method}`, body, "POST", { timeoutMs });
  }

  // ---------- 카카오톡 나에게 보내기 ----------
  // 로그인에서 돌아올 때는 SameSite=Strict 쿠키가 오지 않으므로, 한 번만 쓰는 무작위 state(10분)로만 확인한다
  private states = new Map<string, { at: number; redirect: string }>();
  async kakaoLoginUrl(redirect: string): Promise<string> {
    const key = await getSecret("msg:kakao-key", this.pathEnv);
    if (!key) throw new NotifyError(400, t("먼저 카카오 REST API 키를 넣어 주세요."));
    const state = randomBytes(24).toString("hex");
    const now = Date.now();
    for (const [k, v] of this.states) if (now - v.at > 600_000) this.states.delete(k);
    this.states.set(state, { at: now, redirect });
    const q = new URLSearchParams({ client_id: key, redirect_uri: redirect, response_type: "code", scope: "talk_message", state });
    return `https://kauth.kakao.com/oauth/authorize?${q}`;
  }
  async kakaoCallback(code: string, state: string): Promise<void> {
    const st = this.states.get(state);
    this.states.delete(state);
    if (!st || Date.now() - st.at > 600_000) throw new NotifyError(400, t("로그인 요청이 오래됐거나 이 화면에서 시작한 것이 아니에요. 설정에서 다시 '카카오 로그인'을 눌러 주세요."));
    const key = await getSecret("msg:kakao-key", this.pathEnv);
    if (!key || !/^[A-Za-z0-9_-]{10,512}$/.test(code)) throw new NotifyError(400, t("카카오에서 받은 값이 이상해요. 다시 시도해 주세요."));
    const r = await this.req("https://kauth.kakao.com/oauth/token", undefined, "POST", { form: await this.withKakaoSecret({ grant_type: "authorization_code", client_id: key, redirect_uri: st.redirect, code }) });
    if (!r.ok || !r.json?.access_token || !r.json?.refresh_token) throw new NotifyError(502, t("카카오 로그인을 끝내지 못했어요 (응답 {status}). Redirect URI와 동의항목 '카카오톡 메시지 전송'을 확인해 주세요.", { status: r.status }));
    await this.saveKakaoTokens(r.json);
  }
  private async withKakaoSecret(form: Record<string, string>): Promise<Record<string, string>> {
    const sc = await getSecret("msg:kakao-secret", this.pathEnv);
    return sc ? { ...form, client_secret: sc } : form;
  }
  private async saveKakaoTokens(j: any) {
    await setSecret("msg:kakao", String(j.access_token), this.pathEnv);
    if (j.refresh_token) await setSecret("msg:kakao-refresh", String(j.refresh_token), this.pathEnv);
    await setSecret("msg:kakao-exp", String(Date.now() + (Number(j.expires_in) || 3600) * 1000), this.pathEnv);
  }
  private async kakaoToken(): Promise<string> {
    const [access, exp] = [await getSecret("msg:kakao", this.pathEnv), Number(await getSecret("msg:kakao-exp", this.pathEnv))];
    if (access && exp - Date.now() > 60_000) return access;
    const [key, refresh] = [await getSecret("msg:kakao-key", this.pathEnv), await getSecret("msg:kakao-refresh", this.pathEnv)];
    if (!key || !refresh) throw new NotifyError(400, t("카카오톡이 연결돼 있지 않아요."));
    const r = await this.req("https://kauth.kakao.com/oauth/token", undefined, "POST", { form: await this.withKakaoSecret({ grant_type: "refresh_token", client_id: key, refresh_token: refresh }) });
    if (!r.ok || !r.json?.access_token) throw new NotifyError(502, t("카카오 로그인이 만료됐어요. 설정에서 다시 '카카오 로그인'을 해 주세요."));
    await this.saveKakaoTokens(r.json);
    return String(r.json.access_token);
  }
  private async sendKakao(note: Note) {
    const token = await this.kakaoToken();
    const tpl = kakaoTemplate(note);
    const r = await this.req("https://kapi.kakao.com/v2/api/talk/memo/default/send", undefined, "POST", { form: { template_object: JSON.stringify(tpl) }, bearer: token });
    if (!r.ok) throw new NotifyError(502, t("카카오톡으로 보내지 못했어요 (응답 {status}). 동의항목 '카카오톡 메시지 전송'을 확인해 주세요.", { status: r.status }));
  }

  /** 연결된 모든 채널로 (하나가 실패해도 나머지는 보낸다). 보낸 채널 수 */
  async broadcast(note: Note): Promise<number> {
    const st = await this.status();
    let n = 0;
    await Promise.all(CHANNELS.filter((c) => st[c]).map((c) => this.send(c, note).then(() => n++).catch(() => {})));
    return n;
  }
}

// ---------- 알림 모양: 제목 · 한 줄 · 항목 · 단추. 대화 내용 · 명령 · 파일 내용 · 전체 경로는 넣지 않는다 ----------
export type NoteKind = "waiting" | "done" | "error" | "test";
export interface Note {
  kind: NoteKind;
  title: string;
  line: string;
  items: [string, string][];
  url?: string;       // 휴대폰 연결이 켜져 있을 때만 (내 Tailscale 주소)
  summary?: string;   // "한 줄 요약 같이 보내기"를 켰을 때만
  report?: string;    // "알림에 보고서 링크 붙이기"를 켰을 때만 (휴대폰 연결 주소, 맨 아래 한 줄)
  pane?: string;      // 어느 대화의 알림인지 (보내지 않음. 답장이 그 대화로 가게)
  ask?: { id: string; level: string; title: string };   // 기다리는 확인이 하나일 때 (보내지 않음. 단추용)
}
export interface TelegramExtra { rows?: { text: string; callback_data: string }[][]; line?: string }
export interface DiscordExtra { buttons?: { label: string; id: string; style: "ok" | "no" }[]; line?: string }
const EMOJI: Record<NoteKind, string> = { waiting: "🟠", done: "🟢", error: "🔴", test: "🔵" };
const COLOR: Record<NoteKind, number> = { waiting: 0xfdba7f, done: 0x3ba55d, error: 0xe5484d, test: 0x6f5bc4 };

/** 폴더 이름만 (맥 · 윈도우 경로 모두) */
export const folderName = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).pop() || folder;

/** 걸린 시간: "1분 안" · "12분" · "1시간 5분" */
export function took(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return t("1분 안");
  return m < 60 ? t("{m}분", { m }) : t("{h}시간 {m}분", { h: Math.floor(m / 60), m: m % 60 });
}

export function noteFor(kind: "waiting" | "done" | "error", f: { title: string; agent: string; folder: string; waiting?: number; ms?: number; url?: string; summary?: string; report?: string; pane?: string; ask?: Note["ask"] }): Note {
  const items: [string, string][] = [[t("대화"), f.title || f.agent], [t("폴더"), folderName(f.folder)]];
  if (kind === "waiting") items.push([t("기다리는 확인"), t("{n}개", { n: f.waiting || 1 })]);
  if (kind === "done" && f.ms !== undefined) items.push([t("걸린 시간"), took(f.ms)]);
  items.push([t("에이전트"), f.agent]);
  const p = { agent: f.agent, ga: "가" };   // 조사는 따로 넘겨서 번역할 때 뺄 수 있게
  return {
    kind, items, url: f.url, summary: kind === "error" ? undefined : f.summary, report: f.report, pane: f.pane, ask: kind === "waiting" ? f.ask : undefined,
    title: kind === "done" ? t("일을 끝냈어요") : kind === "waiting" ? t("확인이 필요해요") : t("문제가 생겼어요"),
    line: kind === "done" ? t("{agent}{ga} 일을 끝냈어요.", p) : kind === "waiting" ? t("{agent}{ga} 내 확인을 기다려요.", p) : t("자세한 내용은 두레에서 확인해 주세요."),
  };
}

/** 1분 안에 같은 종류가 여러 개 → 하나로 */
export function mergeNotes(list: Note[]): Note {
  const k = list[0].kind, n = list.length;
  const col = (label: string) => list.map((x) => x.items.find((i) => i[0] === label)?.[1] ?? "").filter(Boolean).join(" · ");
  return {
    kind: k, url: list.find((x) => x.url)?.url?.replace(/#.*$/, ""),
    title: k === "done" ? t("대화 {n}개가 일을 끝냈어요", { n }) : k === "waiting" ? t("확인이 필요한 대화가 {n}개예요", { n }) : t("대화 {n}개에서 문제가 생겼어요", { n }),
    line: t("1분 안에 생긴 것을 모았어요."),
    items: [[t("대화"), col(t("대화"))], [t("폴더"), col(t("폴더"))]],
  };
}

/** 같은 종류는 1분에 한 번: 처음 것은 바로, 그 뒤 1분 안에 온 것은 1분이 차면 한꺼번에 */
export class Gather {
  private out: (n: Note) => void;
  private gap: number;
  private now: () => number;
  private last = new Map<NoteKind, number>();
  private wait = new Map<NoteKind, { notes: Note[]; timer: ReturnType<typeof setTimeout> }>();
  constructor(out: (n: Note) => void, gap = 60_000, now: () => number = Date.now) { this.out = out; this.gap = gap; this.now = now; }
  push(n: Note) {
    const w = this.wait.get(n.kind);
    if (w) { w.notes.push(n); return; }
    const since = this.now() - (this.last.get(n.kind) ?? -Infinity);
    if (since >= this.gap) { this.last.set(n.kind, this.now()); this.out(n); return; }
    const timer = setTimeout(() => this.flush(n.kind), this.gap - since);
    timer.unref?.();
    this.wait.set(n.kind, { notes: [n], timer });
  }
  flush(k: NoteKind) {
    const w = this.wait.get(k);
    if (!w) return;
    this.wait.delete(k); clearTimeout(w.timer);
    this.last.set(k, this.now());
    this.out(w.notes.length === 1 ? w.notes[0] : mergeNotes(w.notes));
  }
  close() { for (const w of this.wait.values()) clearTimeout(w.timer); this.wait.clear(); }
}

const BRAND = () => t("두레");
const OPEN = () => t("두레에서 열기");
const SUM = (s: string) => t("요약: {text}", { text: s });
const REPORT = () => t("📄 보고서 보기");

/** 글자만 (카카오톡 · 미리보기용) */
export function plainText(n: Note, max = Infinity): string {
  const body = [`[${BRAND()}] ${n.title}`, n.line, ...(n.summary ? [SUM(n.summary)] : []), "", ...n.items.map(([a, b]) => `${a}: ${b}`)].join("\n");
  if (!n.report) return body.slice(0, max);
  const tail = `\n${REPORT()}: ${n.report}`;   // 넘치면 위를 줄이고 링크 줄은 남긴다
  return body.slice(0, Math.max(0, max - tail.length)) + tail;
}

const escSlack = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function slackBody(n: Note) {
  const blocks: unknown[] = [
    { type: "header", text: { type: "plain_text", text: `${EMOJI[n.kind]} ${n.title}`.slice(0, 150), emoji: true } },
    { type: "section", text: { type: "mrkdwn", text: escSlack(n.line + (n.summary ? "\n" + SUM(n.summary) : "")) } },
  ];
  if (n.items.length) blocks.push({ type: "section", fields: n.items.slice(0, 10).map(([a, b]) => ({ type: "mrkdwn", text: `*${escSlack(a)}*\n${escSlack(b)}`.slice(0, 2000) })) });
  if (n.url) blocks.push({ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: OPEN() }, url: n.url }] });
  if (n.report) blocks.push({ type: "section", text: { type: "mrkdwn", text: `<${n.report}|${escSlack(REPORT())}>` } });
  blocks.push({ type: "context", elements: [{ type: "plain_text", text: BRAND() }] });
  return { text: `${n.title} · ${n.line}`, blocks };   // text: 알림 미리보기 글
}

const escMd = (s: string) => s.replace(/([\\*_~`|>\[\]()#-])/g, "\\$1");
/** 디스코드: 웹후크는 embed만, 봇(extra를 줌)은 "두레에서 열기"를 단추로 · 허용 · 거부 단추 */
export function discordBody(n: Note, extra?: DiscordExtra) {
  const bot = !!extra;
  const desc = [escMd(n.line), ...(extra?.line ? [escMd(extra.line)] : []), ...(n.summary ? [escMd(SUM(n.summary))] : []), ...(n.url && !bot ? ["", `[${escMd(OPEN())} →](${n.url})`] : []), ...(n.report ? ["", `[${escMd(REPORT())}](${n.report})`] : [])].join("\n");
  return {
    allowed_mentions: { parse: [] },   // @everyone 같은 호출이 울리지 않게
    embeds: [{ title: n.title.slice(0, 256), description: desc.slice(0, 4000), color: COLOR[n.kind], ...(n.url ? { url: n.url } : {}),
      fields: n.items.slice(0, 25).map(([a, b]) => ({ name: a.slice(0, 256), value: (b || "-").slice(0, 1024), inline: true })), footer: { text: BRAND() } }],
    ...(bot ? (() => {
      const row = [...(extra.buttons ?? []).map((b) => ({ type: 2, style: b.style === "ok" ? 3 : 4, label: b.label.slice(0, 80), custom_id: b.id })), ...(n.url ? [{ type: 2, style: 5, label: OPEN(), url: n.url }] : [])];
      return row.length ? { components: [{ type: 1, components: row }] } : {};
    })() : {}),
  };
}

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function telegramBody(n: Note, extra?: TelegramExtra) {
  const text = [`<b>${EMOJI[n.kind]} ${escHtml(n.title)}</b>`, escHtml(n.line), ...(extra?.line ? [escHtml(extra.line)] : []), ...(n.summary ? [`<i>${escHtml(SUM(n.summary))}</i>`] : []), "",
    ...n.items.map(([a, b]) => `<b>${escHtml(a)}</b> ${escHtml(b)}`), ...(n.report ? ["", `<a href="${escHtml(n.report)}">${escHtml(REPORT())}</a>`] : [])].join("\n");
  const rows: unknown[][] = [...(extra?.rows ?? []), ...(n.url ? [[{ text: OPEN(), url: n.url }]] : [])];
  return { text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true, ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) };
}

/** 카카오 기본 텍스트 템플릿: 글 200자 + 단추 하나. 단추 주소의 도메인은 카카오 앱의 "웹 도메인"에 등록돼 있어야 열린다 */
export function kakaoTemplate(n: Note) {
  const link = n.url ?? "http://127.0.0.1";
  return { object_type: "text", text: plainText(n, 200), link: { web_url: link, mobile_web_url: link }, ...(n.url ? { button_title: OPEN() } : {}) };
}
