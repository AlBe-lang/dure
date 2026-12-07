// 메신저 알림에 답장해서 이어서 하기 (텔레그램 · 디스코드 봇).
// - 두레가 메신저에 연결해 새 메시지를 받아 온다 (텔레그램은 물어 가져오기, 디스코드는 게이트웨이). 내 컴퓨터에 새로 열리는 문은 없다
// - 내 계정 하나만: 두레에 뜬 6자리 숫자를 보낸 계정(과 그 대화방 · 채널)의 답장만 받는다
// - 되는 일: 알림에 답장 → 그 대화에 부탁, 보통·주의 권한 허용·거부. 위험한 일 · "항상 허용"은 안 된다
// - 메신저로 돌려보내는 말은 "받았어요" 같은 짧은 안내뿐 (에이전트의 답은 보내지 않는다)
import { randomBytes, randomInt } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deleteSecret, getSecret, hasSecret, setSecret } from "./secrets.ts";
import { t } from "./i18n.ts";
import type { DiscordExtra, Note, Notifier, TelegramExtra } from "./notify.ts";

export interface ReplyHost {
  enabled: () => Promise<boolean>;                                   // 설정 "메신저에서 답장으로 이어서 하기"
  send: (paneId: string, text: string) => Promise<string | null>;  // 못 보내면 이유
  answer: (paneId: string, permId: string, allow: boolean) => "ok" | "danger" | "gone";
  title: (paneId: string) => string | undefined;
}
export interface ReplyStatus { verified: boolean; code: string | null; expires: number | null; error?: string }

const CODE_MS = 5 * 60_000;
const LINK_MS = 7 * 24 * 3600_000;
const ASK_MS = 24 * 3600_000;
const PER_MIN = 10;
const sleep = (ms: number) => new Promise<void>((ok) => { const h = setTimeout(ok, ms); h.unref?.(); });
type Link = { pane: string; url?: string; at: number };

/** 텔레그램 · 디스코드가 같이 쓰는 것: 6자리 확인, 내 계정만, 1분 제한, 알림 ↔ 대화 기억, 허용·거부 단추 표 */
abstract class Replies {
  protected n: Notifier;
  protected pathEnv: string;
  protected host: ReplyHost;
  protected now: () => number;
  protected abstract readonly keys: { token: string; user: string; chat: string };
  private file: string;
  private links = new Map<string, Link>();   // 알림 메시지 번호 → 대화
  private asks = new Map<string, { pane: string; perm: string; title: string; at: number }>();
  protected code: { value: string; at: number; tries: number } | null = null;
  protected on = false;          // 켜져 있고 내 계정을 확인함
  protected stopped = true;
  private recent: number[] = [];
  private warned = 0;
  private loaded: Promise<void>;

  constructor(n: Notifier, pathEnv: string, file: string, host: ReplyHost, now?: () => number) {
    this.n = n; this.pathEnv = pathEnv; this.file = file; this.host = host; this.now = now ?? Date.now;
    this.loaded = readFile(this.file, "utf8").then((s) => {
      for (const [id, v] of Object.entries(JSON.parse(s) as Record<string, Link>))
        if (typeof v?.pane === "string" && typeof v.at === "number" && this.now() - v.at < LINK_MS) this.links.set(id, v);
    }).catch(() => {});
  }

  protected abstract running(): boolean;
  protected abstract begin(): void;                                   // 받아 오기 시작 (이미 돌면 부르지 않음)
  protected abstract end(): void;
  protected abstract say(chat: string, text: string, replyTo?: string): Promise<void>;
  protected error(): string | undefined { return undefined; }

  protected codeLive() { return !!this.code && this.now() - this.code.at < CODE_MS; }

  async status(): Promise<ReplyStatus> {
    const live = this.codeLive() ? this.code : null;
    return { verified: await hasSecret(this.keys.user, this.pathEnv).catch(() => false), code: live?.value ?? null, expires: live ? live.at + CODE_MS : null, error: this.error() };
  }

  /** 내 계정 확인용 6자리 (5분, 한 번만, 틀린 숫자 5번이면 버림) */
  async startCode(): Promise<{ code: string; expires: number }> {
    this.code = { value: String(randomInt(0, 1_000_000)).padStart(6, "0"), at: this.now(), tries: 0 };
    await this.sync();
    return { code: this.code.value, expires: this.code.at + CODE_MS };
  }

  /** 설정 · 연결이 바뀌면 부른다: 필요할 때만 받아 온다 */
  async sync(): Promise<void> {
    const connected = await hasSecret(this.keys.token, this.pathEnv).catch(() => false);
    const verified = connected && await hasSecret(this.keys.user, this.pathEnv).catch(() => false);
    this.on = connected && verified && await this.host.enabled().catch(() => false);
    if (!connected) this.code = null;
    const live = this.codeLive();
    if ((this.on || live) && !this.running()) { this.stopped = false; this.begin(); }
    if (!this.on && !live) { this.stopped = true; this.end(); }
  }
  stop() { this.stopped = true; this.on = false; this.code = null; this.end(); }
  protected keepGoing() { return !this.stopped && (this.on || this.codeLive()); }

  /** 받은 글 하나. 내 계정 확인 숫자면 true */
  protected async verify(text: string, user: string, chat: string): Promise<boolean> {
    if (!this.codeLive() || !/^[\d\s-]{6,9}$/.test(text)) return false;
    if (text.replace(/\D/g, "") === this.code!.value) {
      await setSecret(this.keys.user, user, this.pathEnv);
      await setSecret(this.keys.chat, chat, this.pathEnv);
      this.code = null;
      await this.verified(chat);
      await this.sync();
      return true;
    }
    if (++this.code!.tries >= 5) this.code = null;
    return true;
  }
  protected async verified(chat: string): Promise<void> {
    await this.say(chat, t("✅ 두레와 연결됐어요. 이제 알림에 답장하면 그 대화로 보내요."));
  }

  /** 내 계정이 내 대화방 · 채널에 쓴 글 */
  protected async incoming(m: { user: string; chat: string; text: string; id: string; replyTo?: string }) {
    if (await this.verify(m.text, m.user, m.chat)) return;
    const [me, myChat] = [await getSecret(this.keys.user, this.pathEnv), await getSecret(this.keys.chat, this.pathEnv)];
    if (!me || m.user !== me || m.chat !== myChat || !this.on) return;   // 내 계정이 아니면 답하지 않는다
    const now = this.now();
    this.recent = this.recent.filter((x) => now - x < 60_000);
    if (this.recent.length >= PER_MIN) {
      if (now - this.warned > 60_000) { this.warned = now; await this.say(m.chat, t("1분에 {n}개까지 받아요. 잠깐 뒤에 다시 보내 주세요.", { n: PER_MIN })); }
      return;
    }
    this.recent.push(now);
    await this.loaded;
    const link = m.replyTo ? this.links.get(m.replyTo) : undefined;
    if (!link) return this.say(m.chat, t("두레 알림에 답장해 주세요. 그래야 어느 대화로 보낼지 알 수 있어요."), m.id);
    if (!m.text) return this.say(m.chat, t("글로 보내 주세요."), m.id);
    const err = await this.host.send(link.pane, m.text);
    await this.say(m.chat, err ?? t("⏳ 받았어요. \"{title}\"에 보냈어요.", { title: this.host.title(link.pane) ?? "" }), m.id);
  }

  /** 단추를 누름. 답할 말과, 단추를 지울지 · 결과 한 줄 */
  protected async press(user: string, data: string): Promise<{ text: string; strip: boolean; after?: string }> {
    const me = await getSecret(this.keys.user, this.pathEnv);
    if (!me || user !== me || !this.on) return { text: t("이 계정의 답은 받지 않아요."), strip: false };
    const hit = /^([ad]):([0-9a-f]{12})$/.exec(data);
    const ask = hit ? this.asks.get(hit[2]) : undefined;
    if (!hit || !ask) return { text: t("이미 답했거나 지난 질문이에요."), strip: false };
    const allow = hit[1] === "a";
    const r = this.host.answer(ask.pane, ask.perm, allow);
    if (r === "danger") return { text: t("위험한 일은 메신저에서 허용할 수 없어요."), strip: false };
    this.asks.delete(hit[2]);
    if (r === "gone") return { text: t("이미 답했거나 지난 질문이에요."), strip: true };
    return { text: allow ? t("허용했어요") : t("거부했어요"), strip: true, after: allow ? t("✅ 허용: {title}", { title: ask.title }) : t("✋ 거부: {title}", { title: ask.title }) };
  }
  protected linkUrl(id: string) { return this.links.get(id)?.url; }

  /** 알림에 더할 것: 기다리는 확인이 하나면 허용·거부 단추 표 (위험한 일은 안내 한 줄만) */
  protected ask(note: Note): { tok?: string; line?: string } | undefined {
    if (!this.on || !note.pane || !note.ask) return undefined;
    if (note.ask.level === "danger") return { line: t("위험한 일은 메신저에서 허용할 수 없어요. 두레나 휴대폰에서 확인해 주세요.") };
    const tok = randomBytes(6).toString("hex");
    const now = this.now();
    for (const [k, v] of this.asks) if (now - v.at > ASK_MS) this.asks.delete(k);
    if (this.asks.size >= 200) this.asks.delete(this.asks.keys().next().value!);
    this.asks.set(tok, { pane: note.pane, perm: note.ask.id, title: note.ask.title, at: now });
    return { tok };
  }

  protected async remember(id: string, pane: string, url?: string) {
    await this.loaded;
    const now = this.now();
    this.links.set(id, { pane, url, at: now });
    for (const [k, v] of this.links) if (now - v.at > LINK_MS) this.links.delete(k);
    while (this.links.size > 500) this.links.delete(this.links.keys().next().value!);
    try {
      await mkdir(join(this.file, ".."), { recursive: true, mode: 0o700 });
      await writeFile(this.file, JSON.stringify(Object.fromEntries(this.links)), { mode: 0o600 });
      await chmod(this.file, 0o600);
    } catch { /* 기억 못 해도 알림은 간다 */ }
  }
}

// ---------- 텔레그램: getUpdates로 물어 가져오기 ----------
export class TelegramReplies extends Replies {
  protected readonly keys = { token: "msg:telegram", user: "msg:telegram-user", chat: "msg:telegram-chat" };
  private waitSec: number;
  private loop: Promise<void> | null = null;
  private offset = 0;
  private since = 0;

  constructor(n: Notifier, pathEnv: string, dataDir: string, host: ReplyHost, opts: { now?: () => number; waitSec?: number } = {}) {
    super(n, pathEnv, join(dataDir, "msg-links.json"), host, opts.now);
    this.waitSec = opts.waitSec ?? 25;
    n.onSent.push((ch, note, res) => { if (ch === "telegram" && note.pane && typeof res?.result?.message_id === "number") void this.remember(String(res.result.message_id), note.pane, note.url); });
    n.telegramExtra = (note) => this.extra(note);
  }
  protected running() { return !!this.loop; }
  protected begin() { this.since = this.now(); this.loop = this.run().finally(() => { this.loop = null; }); }
  protected end() { /* 돌던 것은 다음 바퀴에서 멈춘다 */ }

  private async run() {
    while (this.keepGoing()) {
      let r;
      try { r = await this.n.telegram("getUpdates", { offset: this.offset, timeout: this.waitSec, allowed_updates: ["message", "callback_query"] }, (this.waitSec + 10) * 1000); }
      catch { await sleep(5_000); continue; }
      if (!r.ok || !Array.isArray(r.json?.result)) { await sleep(5_000); continue; }
      for (const u of r.json.result) {
        if (typeof u?.update_id === "number") this.offset = Math.max(this.offset, u.update_id + 1);
        if (this.stopped) break;
        await this.handle(u).catch(() => {});
      }
    }
  }

  protected async say(chat: string, text: string, replyTo?: string) {
    await this.n.telegram("sendMessage", { chat_id: chat, text, ...(replyTo ? { reply_parameters: { message_id: Number(replyTo), allow_sending_without_reply: true } } : {}) }).catch(() => {});
  }

  private async handle(u: any) {
    if (u.callback_query) return this.onButton(u.callback_query);
    const m = u.message;
    if (!m?.from || m.chat?.type !== "private" || typeof m.date !== "number" || m.date * 1000 < this.since - 5_000) return;   // 예전 메시지는 무시
    await this.incoming({ user: String(m.from.id), chat: String(m.chat.id), text: typeof m.text === "string" ? m.text.trim() : "", id: String(m.message_id),
      replyTo: typeof m.reply_to_message?.message_id === "number" ? String(m.reply_to_message.message_id) : undefined });
  }

  private async onButton(q: any) {
    const r = await this.press(String(q.from?.id), String(q.data ?? ""));
    const msg = q.message;
    if (r.strip && msg?.chat?.id !== undefined && typeof msg.message_id === "number") {   // 단추를 지워 두 번 누르지 않게 ("두레에서 열기"는 남김)
      const url = this.linkUrl(String(msg.message_id));
      await this.n.telegram("editMessageReplyMarkup", { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: url ? [[{ text: t("두레에서 열기"), url }]] : [] } }).catch(() => {});
    }
    await this.n.telegram("answerCallbackQuery", { callback_query_id: q.id, text: r.text }).catch(() => {});
    if (r.after && msg?.chat?.id !== undefined) await this.say(String(msg.chat.id), r.after, String(msg.message_id));
  }

  private extra(note: Note): TelegramExtra | undefined {
    const a = this.ask(note);
    if (!a) return undefined;
    if (a.line) return { line: a.line };
    return { rows: [[{ text: t("허용"), callback_data: `a:${a.tok}` }, { text: t("거부"), callback_data: `d:${a.tok}` }]] };
  }
}

// ---------- 디스코드 봇: 게이트웨이(웹소켓)로 받기 ----------
/** 브라우저와 같은 모양의 웹소켓 (Node 기본 WebSocket. 시험은 가짜를 넣는다) */
export interface Sock {
  send(data: string): void;
  close(code?: number): void;
  onopen: ((e?: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
  onerror: ((e?: unknown) => void) | null;
}
const GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json";
const INTENTS = (1 << 9) | (1 << 15);   // 서버 채널 메시지 · 메시지 내용
const gatewayOk = (u: string) => { try { const x = new URL(u); return x.protocol === "wss:" && (x.hostname === "gateway.discord.gg" || x.hostname.endsWith(".discord.gg")); } catch { return false; } };

export class DiscordReplies extends Replies {
  protected readonly keys = { token: "msg:discord-bot", user: "msg:discord-user", chat: "msg:discord-channel" };
  private open: (url: string) => Sock;
  private ws: Sock | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private acked = true;
  private seq: number | null = null;
  private session: { id: string; url: string } | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private fatal: string | undefined;
  private me = "";

  constructor(n: Notifier, pathEnv: string, dataDir: string, host: ReplyHost, opts: { now?: () => number; open?: (url: string) => Sock } = {}) {
    super(n, pathEnv, join(dataDir, "msg-links-discord.json"), host, opts.now);
    this.open = opts.open ?? ((url) => new WebSocket(url) as unknown as Sock);
    n.onSent.push((ch, note, res) => { if (ch === "discord" && note.pane && typeof res?.id === "string") void this.remember(res.id, note.pane, note.url); });
    n.discordExtra = (note) => this.extra(note);
  }
  protected error() { return this.fatal; }
  protected running() { return !!this.ws || !!this.retry; }
  async sync() { if (!(await hasSecret(this.keys.token, this.pathEnv).catch(() => false))) this.fatal = undefined; return super.sync(); }
  async startCode() { this.fatal = undefined; return super.startCode(); }
  /** 봇을 새로 연결했을 때: 지난 오류를 지우고 처음부터 */
  reset() { this.fatal = undefined; this.end(); }

  protected begin() { this.connect(); }
  protected end() {
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    if (this.beat) { clearInterval(this.beat); this.beat = null; }
    const ws = this.ws; this.ws = null; this.session = null; this.seq = null;
    try { ws?.close(1000); } catch { /* 이미 닫힘 */ }
  }

  private async connect() {
    this.retry = null;
    if (!this.keepGoing() || this.fatal) return;
    const token = await getSecret(this.keys.token, this.pathEnv).catch(() => null);
    if (!token || !this.keepGoing()) return;
    const url = this.session && gatewayOk(this.session.url) ? `${this.session.url}/?v=10&encoding=json` : GATEWAY;
    let ws: Sock;
    try { ws = this.open(url); } catch { return this.again(); }
    this.ws = ws;
    const out = (p: unknown) => { try { ws.send(JSON.stringify(p)); } catch { /* 닫히는 중 */ } };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      let p: any; try { p = JSON.parse(String(e.data)); } catch { return; }
      if (typeof p.s === "number") this.seq = p.s;
      if (p.op === 10) {   // Hello: 박동을 시작하고 처음이면 identify, 이어 붙기면 resume
        const ms = Math.max(1000, Number(p.d?.heartbeat_interval) || 41_250);
        this.acked = true;
        if (this.beat) clearInterval(this.beat);
        this.beat = setInterval(() => { if (!this.acked) { try { ws.close(4000); } catch { /* */ } return; } this.acked = false; out({ op: 1, d: this.seq }); }, Math.floor(ms * 0.9));
        this.beat.unref?.();
        if (this.session) out({ op: 6, d: { token, session_id: this.session.id, seq: this.seq } });
        else out({ op: 2, d: { token, intents: INTENTS, properties: { os: process.platform, browser: "dure", device: "dure" } } });
      } else if (p.op === 11) this.acked = true;
      else if (p.op === 1) out({ op: 1, d: this.seq });
      else if (p.op === 7) { try { ws.close(4000); } catch { /* */ } }                      // 다시 연결해 달라
      else if (p.op === 9) { if (!p.d) { this.session = null; this.seq = null; } try { ws.close(4000); } catch { /* */ } }
      else if (p.op === 0) {
        if (p.t === "READY") { this.session = { id: String(p.d?.session_id ?? ""), url: String(p.d?.resume_gateway_url ?? "") }; this.me = String(p.d?.user?.id ?? ""); }
        else if (p.t === "MESSAGE_CREATE") void this.onMessage(p.d).catch(() => {});
        else if (p.t === "INTERACTION_CREATE") void this.onInteraction(p.d).catch(() => {});
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.beat) { clearInterval(this.beat); this.beat = null; }
      const code = Number(e?.code);
      if (code === 4004) this.fatal = t("디스코드가 이 봇 토큰을 받지 않아요. 봇을 다시 연결해 주세요.");
      else if (code === 4014) this.fatal = t("개발자 페이지의 Bot에서 Message Content Intent를 켜고 Save Changes를 누른 뒤 다시 연결해 주세요.");
      else if (code >= 4010 && code <= 4013) this.fatal = t("디스코드에 연결하지 못했어요 (닫힘 {code}).", { code });
      if ([4007, 4009].includes(code)) { this.session = null; this.seq = null; }
      if (!this.fatal) this.again();
    };
    ws.onerror = () => { /* onclose가 뒤따른다 */ };
  }
  private again() { if (this.keepGoing() && !this.retry) { this.retry = setTimeout(() => void this.connect(), 3_000); this.retry.unref?.(); } }

  protected async say(chat: string, text: string, replyTo?: string) {
    await this.n.discord("POST", `/channels/${chat}/messages`, { content: text, allowed_mentions: { parse: [] }, ...(replyTo ? { message_reference: { message_id: replyTo, fail_if_not_exists: false } } : {}) }).catch(() => {});
  }
  protected async verified(chat: string) {
    const r = await this.n.discord("GET", `/channels/${chat}`).catch(() => null);
    const name = typeof r?.json?.name === "string" ? r.json.name.slice(0, 100) : "";
    if (name) await setSecret("msg:discord-channel-name", name, this.pathEnv); else await deleteSecret("msg:discord-channel-name", this.pathEnv);
    await this.say(chat, t("✅ 두레와 연결됐어요. 이제 이 채널로 알림을 보내요. 알림에 답장하면 그 대화로 보내요."));
  }

  private async onMessage(d: any) {
    if (!d?.author?.id || d.author.bot || d.author.id === this.me || typeof d.channel_id !== "string" || typeof d.id !== "string") return;
    await this.incoming({ user: String(d.author.id), chat: d.channel_id, text: typeof d.content === "string" ? d.content.trim() : "", id: d.id,
      replyTo: typeof d.message_reference?.message_id === "string" ? d.message_reference.message_id : undefined });
  }

  private async onInteraction(d: any) {
    if (d?.type !== 3 || typeof d.id !== "string" || typeof d.token !== "string" || !/^[A-Za-z0-9._-]{10,500}$/.test(d.token)) return;
    const user = String(d.member?.user?.id ?? d.user?.id ?? "");
    const r = await this.press(user, String(d.data?.custom_id ?? ""));
    const cb = `/interactions/${d.id}/${d.token}/callback`;
    const msgId = typeof d.message?.id === "string" ? d.message.id : "";
    if (r.strip && msgId) {   // 단추를 지워 두 번 누르지 않게 ("두레에서 열기"는 남김)
      const url = this.linkUrl(msgId);
      await this.n.discord("POST", cb, { type: 7, data: { components: url ? [{ type: 1, components: [{ type: 2, style: 5, label: t("두레에서 열기"), url }] }] : [] } }).catch(() => {});
      if (r.after && typeof d.channel_id === "string") await this.say(d.channel_id, r.after, msgId);
    } else await this.n.discord("POST", cb, { type: 4, data: { content: r.text, flags: 64 } }).catch(() => {});   // 누른 사람에게만 보이는 답
  }

  private extra(note: Note): DiscordExtra {
    const a = this.ask(note);
    if (!a) return {};
    if (a.line) return { line: a.line };
    return { buttons: [{ label: t("허용"), id: `a:${a.tok}`, style: "ok" }, { label: t("거부"), id: `d:${a.tok}`, style: "no" }] };
  }
}
