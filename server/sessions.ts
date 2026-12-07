// 작업 창 하나 = 세션 하나 = 에이전트 프로세스 하나.
// 화면(WebSocket)이 끊겨도 세션은 서버에 살아 있고, 다시 붙으면 지난 이벤트를 다시 받는다.
// 대화 기록은 ~/.dure/sessions/ 에도 저장해서, 서버를 껐다 켜면 창이 "쉬는 중"으로 돌아온다.
// 쉬는 창에 말을 보내면 그때 에이전트를 다시 실행해 지난 대화(--resume)에 이어 간다.
import { realpath } from "node:fs/promises";
import type { WebSocket } from "ws";
import { which } from "./agents/discover.ts";
import { KNOWN_AGENTS, type AdapterKind } from "./agents/registry.ts";
import { ClaudeAdapter } from "./adapters/claude.ts";
import { CodexAdapter } from "./adapters/codex.ts";
import { AcpAdapter } from "./adapters/acp.ts";
import type { Adapter, AgentEvent, StartOptions } from "./adapters/types.ts";
import { buildInstructions } from "./blocks.ts";
import { display, expand, FolderError, insideHome } from "./folders.ts";
import { randomBytes } from "node:crypto";
import { classify, type Classified } from "./permissions.ts";
import type { Store } from "./store.ts";
import { API_KEY_ENV, getSecret } from "./secrets.ts";
import { Gather, noteFor, type Note, type Notifier } from "./notify.ts";
import { t } from "./i18n.ts";
import { canHandoff, changedFiles, cleanGroups, digest, digestLine, fixRequest, lastAnswer, LIMIT, parseReview, reviewRequest, roleLine, roleOf, type Group, type Role, type Run } from "./groups.ts";

export interface OpenMsg {
  t: "open"; paneId: string; agent: string; folder: string;
  perm?: StartOptions["permMode"]; rules?: string; visual?: string; resumeId?: string; model?: string; auth?: "sub" | "api";
  title?: string;   // 대화 이름 (사용자가 적은 것, 비우면 화면이 첫 부탁으로 지음)
}
type ClientMsg =
  | OpenMsg
  | { t: "send"; paneId: string; text: string }
  | { t: "permission"; paneId: string; id: string; allow: boolean; always?: boolean }
  | { t: "close"; paneId: string }
  | { t: "attach" }
  | { t: "groups"; groups: unknown }                       // 묶음 구성 전체 (화면이 바꾸면 통째로 보냄)
  | { t: "group-send"; groupId: string; text: string }     // 묶음 전체에 부탁
  | { t: "group-review"; groupId: string }                 // 자동 넘기기를 껐을 때: 검토 맡기기
  | { t: "group-continue"; groupId: string }               // 상한에 걸려 멈춘 것을 계속
  | { t: "move"; paneId: string; folder: string }
  | { t: "title"; paneId: string; title: string };          // 대화 이름 바꾸기         // 폴더 모으기: 다른 폴더에서 새 대화로

/** 다시 실행할 때 필요한 선택 (창을 열 때 정한 것) */
interface Opts { perm: StartOptions["permMode"]; rules: string; visual: string; model?: string; auth: "sub" | "api" }

interface Session {
  paneId: string; agent: string; folder: string;
  title: string;           // 대화 이름 (빈 글자면 화면이 첫 부탁으로 보여 줌)
  adapter: Adapter | null;   // null = 쉬는 중 (서버가 다시 켜진 뒤 아직 말을 안 보냄)
  log: AgentEvent[];       // 다시 붙는 화면에 보낼 지난 이벤트 (최근 2000개)
  sessionId?: string;
  cwd: string;             // 작업 폴더 실제 경로 (항상 허용 규칙의 폴더)
  realHome: string;
  opts: Opts;
  asked: Map<string, Classified>;   // 답을 기다리는 권한 질문 (분류 결과)
  saveTimer?: ReturnType<typeof setTimeout>;
  notified?: string;   // 마지막으로 메신저에 알린 상태 (같은 상태를 두 번 보내지 않게)
  workSince?: number;  // 이번 일을 시작한 때 (메신저 "걸린 시간")
  status?: string;     // 마지막 상태 (묶음의 차례·넘기기에 씀)
  runPerm?: StartOptions["permMode"];   // 지금 프로세스가 실행된 권한 방식 (역할이 바뀌면 다시 실행)
  restartAfter?: boolean;               // 일이 끝나면 다시 실행 (역할이 바뀌었는데 일하는 중이었음)
  queue: { text: string; hidden?: boolean }[];   // 같은 폴더를 다른 창이 쓰는 중이라 줄 선 말
  seen: Record<string, number>;         // 묶음의 다른 창 기록을 어디까지 알려 줬는지
  viaPhone: Set<string>;                // 휴대폰에서 답한 권한 질문 (기록에 "휴대폰에서"로 남김)
  viaMsg?: Set<string>;                 // 메신저에서 답한 권한 질문 (기록에 "메신저에서"로 남김)
  lastRole?: string;                    // 마지막으로 알려 준 역할 (바뀔 때만 다시 알림)
}

/** 에이전트가 마지막에 한 말의 첫 줄 (80자). "한 줄 요약 같이 보내기"를 켰을 때만 쓴다 */
export function lastSaid(log: AgentEvent[]): string | undefined {
  let text = "";
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e.type === "text") text = e.delta + text;
    else if (e.type === "message-start" && text.trim()) break;
    else if (e.type === "you") break;
  }
  const line = text.split("\n").map((l) => l.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()).find(Boolean);
  return line ? (line.length > 80 ? line.slice(0, 79) + "…" : line) : undefined;
}

/** 보고서 링크: 이번 일(마지막 부탁)을 가리킨다. 열쇠는 넣지 않는다 (등록된 기기만 열림) */
export function reportLink(base: string, paneId: string, log: AgentEvent[]): string | undefined {
  for (let i = log.length - 1; i >= 0; i--) { const e = log[i]; if (e.type === "you") return e.at ? `${base}/#report=${encodeURIComponent(paneId)}.${e.at}` : undefined; }
  return undefined;
}

const PANE_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** 대화 이름: 글자만, 줄바꿈·제어 문자 빼고 60자까지 */
export const cleanTitle = (v: unknown) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) : "");
const UUID = /^[A-Za-z0-9_.:-]{1,80}$/;   // 이어 가기 번호 (Claude·Codex·ACP 모두 이 안에 들어옴)
const PERMS = new Set(["ask", "edits", "auto", "plan", "machine"]);

/** 저장할 때 흘러온 글 조각을 하나로 합친다 (기록이 2000개를 금방 넘지 않게) */
export function compactLog(log: AgentEvent[]): AgentEvent[] {
  const out: AgentEvent[] = [];
  for (const e of log) {
    const last = out[out.length - 1];
    if (e.type === "text" && last?.type === "text") out[out.length - 1] = { type: "text", delta: last.delta + e.delta };
    else out.push(e);
  }
  return out;
}

export class Sessions {
  private map = new Map<string, Session>();
  private sockets = new Set<WebSocket>();
  /** 휴대폰에서 붙은 화면 (보기 · 권한 · 부탁만) */
  private remotes = new WeakMap<WebSocket, { id: string; did: (action: string) => void }>();
  /** 확인이 필요해졌을 때 (휴대폰 알림). 개수와 이름만 넘긴다 */
  onWaiting?: (count: number, name: string) => void;
  /** 메신저 알림의 "두레에서 열기" 주소 (휴대폰 연결이 켜져 있을 때만, 내 Tailscale 주소) */
  linkBase?: () => string | undefined;
  /** 같은 종류의 메신저 알림은 1분에 한 번 (그 사이 것은 모아서) */
  private gather = new Gather((n) => { void this.notifier?.broadcast(n).catch(() => 0); });
  /** 시험용: 같은 종류 알림을 모으는 간격 */
  notifyGap(ms: number) { this.gather.close(); this.gather = new Gather((n) => { void this.notifier?.broadcast(n).catch(() => 0); }, ms); }
  private homeDir: string;
  private pathEnv: string;
  private store: Store | null;
  private notifier: Notifier | null;
  /** 연결 방식에 맞는 어댑터 (시험에서 가짜를 끼우는 자리이기도 함) */
  makeAdapter: (kind: AdapterKind) => Adapter = (kind) => (kind === "claude" ? new ClaudeAdapter() : kind === "codex" ? new CodexAdapter() : new AcpAdapter());

  constructor(homeDir: string, pathEnv: string, store: Store | null = null, notifier: Notifier | null = null) { this.homeDir = homeDir; this.pathEnv = pathEnv; this.store = store; this.notifier = notifier; }

  /** 서버를 켤 때: 저장해 둔 창을 "쉬는 중"으로 되살린다. 답을 못 한 권한 질문은 취소로 표시한다 */
  async restore() {
    if (!this.store) return;
    for (const r of await this.store.loadSessions()) {
      if (this.map.has(r.paneId) || typeof r.agent !== "string" || typeof r.cwd !== "string" || !Array.isArray(r.log)) continue;
      const log: AgentEvent[] = compactLog(r.log);
      const done = new Set(log.filter((e) => e.type === "permission-done").map((e: any) => e.id));
      const pending = log.filter((e): e is Extract<AgentEvent, { type: "permission" }> => e.type === "permission" && !done.has(e.id));
      for (const p of pending) log.push({ type: "permission-done", id: p.id, allow: false, expired: true });
      const last = [...log].reverse().find((e) => e.type === "status") as Extract<AgentEvent, { type: "status" }> | undefined;
      if (last && (last.status === "working" || last.status === "waiting")) log.push({ type: "status", status: "done" });
      const o = r.opts ?? {};
      this.map.set(r.paneId, {
        paneId: r.paneId, agent: r.agent, folder: String(r.folder ?? r.cwd), title: cleanTitle(r.title), cwd: r.cwd, realHome: String(r.realHome ?? this.homeDir),
        adapter: null, log, sessionId: typeof r.sessionId === "string" && UUID.test(r.sessionId) ? r.sessionId : undefined, asked: new Map(), queue: [], seen: {}, viaPhone: new Set(),
        opts: { perm: PERMS.has(o.perm) ? o.perm : "ask", rules: String(o.rules ?? ""), visual: String(o.visual ?? "diagram"), model: typeof o.model === "string" ? o.model : undefined, auth: o.auth === "api" ? "api" : "sub" },
      });
    }
    this.groups = cleanGroups(await this.store.loadGroups(), new Set(this.map.keys()));
    // 꺼지기 전에 주고받던 것: 에이전트가 멈췄으므로 '멈춤'으로 두고 계속하기로 이어 간다
    for (const [id, r] of Object.entries(await this.store.loadRuns())) {
      const g = this.groups.find((x) => x.id === id);
      if (!g || !r || typeof r !== "object") continue;
      const run = r as Run;
      if (run.step === "make" || run.step === "fix" || run.step === "review") { run.step = "stopped"; run.pending = { to: "reviewers" }; }
      this.runs.set(id, run);
    }
  }

  // ---------- 묶음 ----------
  private groups: Group[] = [];
  private runs = new Map<string, Run>();
  /** 같이 일하는 프로젝트: 대화가 둘 이상일 때만 (하나뿐이면 혼자 대화와 같다) */
  private groupOf(paneId: string) { return this.groups.find((g) => g.members.length >= 2 && g.members.includes(paneId)); }
  private nameOf(s: Session) { return KNOWN_AGENTS.find((k) => k.id === s.agent)?.name ?? s.agent; }
  private members(g: Group) { return g.members.map((id) => this.map.get(id)).filter((x): x is Session => !!x); }
  /** 역할에 맞는 권한 방식: 역할 분담의 검토 담당은 "계획만"(읽기 전용) */
  private permFor(s: Session): StartOptions["permMode"] { return roleOf(this.groupOf(s.paneId), s.paneId) === "reviewer" ? "plan" : s.opts.perm; }
  private groupState() {
    return { t: "groups", groups: this.groups, runs: Object.fromEntries([...this.runs].map(([id, r]) => [id, { round: r.round, tokens: r.tokens, step: r.step, limit: LIMIT }])) };
  }
  /** 묶음·주고받기 상태를 모든 화면에 알리고 저장한다 (서버를 껐다 켜도 '계속하기'가 남게) */
  private announce() {
    this.broadcast(this.groupState());
    void this.store?.saveRuns(Object.fromEntries(this.runs)).catch(() => {});
  }
  private busy(s: Session) { return s.status === "working" || s.status === "waiting"; }

  /** 묶음 구성이 바뀜: 저장하고 알리고, 역할이 바뀐 창은 (쉬고 있으면 바로, 일하는 중이면 끝난 뒤) 다시 실행 */
  private async setGroups(raw: unknown) {
    const before = new Map(this.groups.map((g) => [g.id, g]));
    this.groups = cleanGroups(raw, new Set(this.map.keys()));
    // 묶음이 사라졌거나 방식·만들기 담당이 바뀌면 진행 중이던 주고받기는 끝낸다
    for (const id of [...this.runs.keys()]) {
      const g = this.groups.find((x) => x.id === id), b = before.get(id);
      if (!g || !b || g.members.length < 2 || g.way !== b.way || g.maker !== b.maker) this.runs.delete(id);
    }
    await this.store?.saveGroups(this.groups);
    this.announce();
    for (const s of this.map.values()) {
      if (!s.adapter?.running || s.runPerm === undefined || s.runPerm === this.permFor(s)) continue;
      if (this.busy(s)) s.restartAfter = true;
      else await this.restartForRole(s);
    }
  }
  private async restartForRole(s: Session) {
    s.restartAfter = false;
    const a = s.adapter; s.adapter = null;
    await a?.stop();
    this.record(s, { type: "note", text: this.permFor(s) === "plan" && roleOf(this.groupOf(s.paneId), s.paneId) === "reviewer" ? t("역할이 바뀌었어요: 이제 Reviewer예요 (read-only). 다음 말부터 적용돼요.") : t("역할이 바뀌었어요. 다음 말부터 원래 권한 방식으로 해요.") });
  }

  /** 에이전트에게 실제로 보낼 글: (역할이 바뀌었으면 역할) + (다른 창 소식) + 부탁 */
  private withContext(s: Session, text: string, skipDigest = false): string {
    const g = this.groupOf(s.paneId);
    if (!g) return text;
    const role = roleOf(g, s.paneId) as Role;
    const others = this.members(g).filter((m) => m !== s);
    const parts: string[] = [];
    const roleKey = `${g.id}:${role}:${g.maker}`;
    if (s.lastRole !== roleKey) { parts.push(roleLine(role, others.map((o) => this.nameOf(o)))); s.lastRole = roleKey; }
    if (!skipDigest) {   // i18n? 에이전트에게 보내는 말 (역할 이름·묶음 소식·[부탁])
      const lines = others.map((o) => digestLine(this.nameOf(o), roleOf(g, o.paneId) === "maker" ? "만들기 담당" : roleOf(g, o.paneId) === "reviewer" ? "검토 담당" : "같이", o.log, Math.min(s.seen[o.paneId] ?? 0, o.log.length)));
      const d = digest(lines);
      if (d) { parts.push(d); this.record(s, { type: "context", text: d }); }
    }
    for (const o of others) s.seen[o.paneId] = o.log.length;
    return parts.length ? `${parts.join("\n\n")}\n\n[부탁]\n${text}` : text;
  }

  /** 말 보내기 (사람이 보낸 말·묶음 부탁·넘기기 모두 여기로). 같이 방식에서 같은 폴더를 다른 창이 쓰는 중이면 줄 선다 */
  private async deliver(s: Session, text: string, opts: { hidden?: boolean; skipDigest?: boolean } = {}) {
    const g = this.groupOf(s.paneId);
    if (g?.way === "together") {
      const ahead = this.members(g).filter((m) => m !== s && m.cwd === s.cwd && this.busy(m)).length;
      if (ahead || s.queue.length) {
        s.queue.push({ text, hidden: opts.hidden });
        this.record(s, { type: "note", text: t("차례 기다리는 중: 같은 폴더를 다른 창이 쓰고 있어요 (앞에 {n}개). 끝나면 보내요.", { n: Math.max(ahead, 1) }) });
        return;
      }
    }
    const body = this.withContext(s, text, opts.skipDigest);
    if (!s.adapter?.running) {
      const err = await this.startAdapter(s, s.sessionId);
      if (err) return this.record(s, { type: "status", status: "error", message: err });
    }
    s.adapter!.send(body);
  }

  /** 상태가 바뀔 때: 역할 다시 실행, 같은 폴더 줄, 묶음 넘기기 */
  private async onStatus(s: Session, status: string) {
    if (status === "working") return;
    if (status !== "done" && status !== "error" && status !== "idle") return;
    if (s.restartAfter) await this.restartForRole(s);
    const g = this.groupOf(s.paneId);
    if (!g) return;
    // 같은 폴더 줄: 다음 창에 차례
    for (const m of this.members(g)) {
      if (m === s || m.cwd !== s.cwd || !m.queue.length || this.busy(m)) continue;
      if (this.members(g).some((o) => o !== m && o.cwd === m.cwd && this.busy(o))) break;
      const next = m.queue.shift()!;
      const body = this.withContext(m, next.text);
      if (!m.adapter?.running) { const err = await this.startAdapter(m, m.sessionId); if (err) { this.record(m, { type: "status", status: "error", message: err }); continue; } }
      m.adapter!.send(body);
      break;
    }
    if (status !== "done") return;
    const run = this.runs.get(g.id);
    if (!run || g.way !== "split") return;
    const role = roleOf(g, s.paneId);
    if (role === "maker" && (run.step === "make" || run.step === "fix")) {
      if (!g.auto) { run.step = "await-review"; this.announce(); this.record(s, { type: "note", text: t("끝났어요. 검토가 필요하면 프로젝트 위쪽의 '검토 맡기기'를 눌러 주세요.") }); return; }
      return this.toReviewers(g, run);
    }
    if (role === "reviewer" && run.step === "review") {
      const res = parseReview(lastAnswer(s.log, run.startAt[s.paneId] ?? 0));
      run.reviews[s.paneId] = res ?? { ok: null, fixes: [] };
      if (!res) this.record(s, { type: "note", text: t("검토 결과 모양(dure-review)이 없어서 '고칠 것 없음'으로 봤어요.") });
      const reviewers = this.members(g).filter((m) => m.paneId !== g.maker);
      if (reviewers.some((r) => !run.reviews[r.paneId])) return;
      const fixes = reviewers.flatMap((r) => run.reviews[r.paneId].fixes);
      const maker = this.map.get(g.maker);
      if (!fixes.length) {
        run.step = "passed"; this.announce();
        if (maker) this.record(maker, { type: "note", text: t("검토 통과: 고칠 것이 없대요.") });
        return;
      }
      return this.toMaker(g, run, fixes);
    }
  }

  private stopRun(g: Group, run: Run, pending: Run["pending"]) {
    run.step = "stopped"; run.pending = pending;
    this.announce();
    const maker = this.map.get(g.maker);
    if (maker) this.record(maker, { type: "note", text: t("Handoff 상한({rounds}번·토큰 {tokens})에 닿아 멈췄어요. 계속하려면 프로젝트 위쪽의 '계속하기'를 눌러 주세요.", { rounds: LIMIT.rounds, tokens: LIMIT.tokens.toLocaleString("ko-KR") }) });
    const note: Note = { kind: "waiting", title: t("프로젝트가 멈췄어요"), line: t("{name} 프로젝트가 handoff 상한에 닿아 멈췄어요. 계속할지 골라 주세요.", { name: g.name }), items: [[t("프로젝트"), g.name]], url: this.linkBase?.() };
    void this.notifier?.broadcast(note).catch(() => 0);
  }

  /** 만들기 담당이 끝남 → 검토 담당들에게 넘김 */
  private async toReviewers(g: Group, run: Run) {
    if (!canHandoff(run)) return this.stopRun(g, run, { to: "reviewers" });
    const maker = this.map.get(g.maker);
    if (!maker) return;
    run.round++; run.step = "review"; run.reviews = {};
    const reviewers = this.members(g).filter((m) => m !== maker);
    const text = reviewRequest(this.nameOf(maker), run.request, changedFiles(maker.log, run.startAt[maker.paneId] ?? 0), lastAnswer(maker.log, run.startAt[maker.paneId] ?? 0));
    this.announce();
    for (const r of reviewers) {
      this.record(maker, { type: "handoff", dir: "out", other: r.agent, text: t("검토를 맡겼어요") });
      this.record(r, { type: "handoff", dir: "in", other: maker.agent, text: t("검토 요청을 받았어요") });
      run.startAt[r.paneId] = r.log.length;
      for (const o of this.members(g)) if (o !== r) r.seen[o.paneId] = o.log.length;   // 넘기는 글에 이미 담음
      await this.deliver(r, text, { skipDigest: true });
    }
  }

  /** 검토에서 고칠 것이 나옴 → 만들기 담당에게 넘김 */
  private async toMaker(g: Group, run: Run, fixes: string[]) {
    if (!canHandoff(run)) return this.stopRun(g, run, { to: "maker", fixes });
    const maker = this.map.get(g.maker);
    if (!maker) return;
    run.round++; run.step = "fix";
    const reviewers = this.members(g).filter((m) => m !== maker);
    for (const r of reviewers) this.record(r, { type: "handoff", dir: "out", other: maker.agent, text: t("고칠 것 {n}개를 보냈어요", { n: run.reviews[r.paneId]?.fixes.length ?? 0 }) });
    this.record(maker, { type: "handoff", dir: "in", other: reviewers[0]?.agent ?? maker.agent, text: t("고칠 것 {n}개를 받았어요", { n: fixes.length }) });
    run.startAt[maker.paneId] = maker.log.length;
    for (const o of reviewers) maker.seen[o.paneId] = o.log.length;
    this.announce();
    await this.deliver(maker, fixRequest(reviewers.map((r) => this.nameOf(r)), fixes), { skipDigest: true });
  }

  attach(ws: WebSocket, remote?: { id: string; did: (action: string) => void }) {
    this.sockets.add(ws);
    if (remote) this.remotes.set(ws, remote);
    ws.on("close", () => this.sockets.delete(ws));
    ws.on("message", (raw) => {
      let m: ClientMsg;
      try { m = JSON.parse(String(raw)); } catch { return; }
      this.handle(ws, m).catch((e) => this.reply(ws, { t: "error", paneId: (m as any).paneId, message: e instanceof FolderError ? e.message : t("서버에서 문제가 생겼어요.") }));
    });
  }

  private reply(ws: WebSocket, obj: unknown) { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); }
  private broadcast(obj: unknown) { const s = JSON.stringify(obj); for (const ws of this.sockets) if (ws.readyState === ws.OPEN) ws.send(s); }

  private async handle(ws: WebSocket, m: ClientMsg) {
    const remote = this.remotes.get(ws);
    if (remote && m.t !== "attach" && m.t !== "send" && m.t !== "permission") return this.reply(ws, { t: "error", paneId: (m as any).paneId, message: t("휴대폰에서는 할 수 없어요. 컴퓨터에서 해 주세요.") });
    if (m.t === "attach") {
      this.reply(ws, { t: "snapshot", sessions: [...this.map.values()].map((s) => ({ paneId: s.paneId, agent: s.agent, folder: s.folder, title: s.title, sessionId: s.sessionId, running: !!s.adapter?.running, log: s.log })) });
      return this.reply(ws, this.groupState());
    }
    if (m.t === "groups") return this.setGroups(m.groups);
    if (m.t === "group-send" || m.t === "group-review" || m.t === "group-continue") {
      const g = this.groups.find((x) => x.id === m.groupId);
      if (!g) return this.reply(ws, { t: "error", message: t("이 프로젝트를 찾지 못했어요.") });
      if (g.members.length < 2) {   // 대화가 하나뿐: 그 대화에 그냥 보낸다
        const one = this.map.get(g.members[0]);
        if (m.t !== "group-send" || !one || typeof m.text !== "string" || !m.text.trim()) return;
        this.record(one, { type: "you", text: m.text.slice(0, 20000), toGroup: true });
        return this.deliver(one, m.text.slice(0, 20000));
      }
      if (m.t === "group-send") {
        if (typeof m.text !== "string" || !m.text.trim()) return;
        const text = m.text.slice(0, 20000);
        const ms = this.members(g);
        if (g.way === "split") {
          const maker = this.map.get(g.maker)!;
          this.runs.set(g.id, { request: text, round: 0, tokens: 0, step: "make", startAt: Object.fromEntries(ms.map((x) => [x.paneId, x.log.length])), reviews: {} });
          this.announce();
          for (const r of ms) if (r !== maker) this.record(r, { type: "note", text: t("프로젝트 전체 부탁: Maker({name})가 끝나면 검토해요.", { name: this.nameOf(maker) }) });
          this.record(maker, { type: "you", text, toGroup: true });
          return this.deliver(maker, text);
        }
        for (const x of ms) { this.record(x, { type: "you", text, toGroup: true }); await this.deliver(x, text); }
        return;
      }
      const run = this.runs.get(g.id);
      if (m.t === "group-review") {
        const maker = this.map.get(g.maker);
        if (!maker || g.way !== "split") return;
        const r = run ?? { request: "", round: 0, tokens: 0, step: "make" as const, startAt: Object.fromEntries(this.members(g).map((x) => [x.paneId, Math.max(0, x.log.length - 200)])), reviews: {} };
        this.runs.set(g.id, r);
        return this.toReviewers(g, r);
      }
      if (!run || run.step !== "stopped" || !run.pending) return;
      run.round = 0; run.tokens = 0;
      const p = run.pending; run.pending = undefined;
      return p.to === "reviewers" ? this.toReviewers(g, run) : this.toMaker(g, run, p.fixes);
    }
    if (!PANE_ID.test((m as any).paneId ?? "")) return;
    const s = this.map.get((m as any).paneId);
    switch (m.t) {
      case "open": {
        if (s) return this.reply(ws, { t: "opened", paneId: m.paneId, folder: s.folder, title: s.title });
        const cwd = await insideHome(expand(String(m.folder ?? ""), this.homeDir), this.homeDir);   // 홈 밖 폴더는 거절
        const realHome = await realpath(this.homeDir);
        const sess: Session = {
          paneId: m.paneId, agent: String(m.agent), folder: display(cwd, realHome), title: cleanTitle(m.title), adapter: null, log: [], cwd, realHome, asked: new Map(), queue: [], seen: {}, viaPhone: new Set(),
          opts: {
            perm: PERMS.has(m.perm ?? "") ? m.perm! : "ask", rules: String(m.rules ?? ""), visual: String(m.visual ?? "diagram"),
            model: typeof m.model === "string" && /^[A-Za-z0-9._-]{1,60}$/.test(m.model) ? m.model : undefined,
            auth: m.auth === "api" ? "api" : "sub",
          },
        };
        const err = await this.startAdapter(sess, typeof m.resumeId === "string" && UUID.test(m.resumeId) ? m.resumeId : undefined);
        if (err) return this.reply(ws, { t: "error", paneId: m.paneId, message: err });
        this.map.set(m.paneId, sess);
        this.saveSoon(sess);
        return this.broadcast({ t: "opened", paneId: m.paneId, folder: sess.folder, title: sess.title });
      }
      case "send": {
        if (!s) return this.reply(ws, { t: "error", paneId: m.paneId, message: t("이 창은 아직 열리지 않았어요.") });
        if (typeof m.text !== "string" || !m.text.trim()) return;
        const text = m.text.slice(0, 20000);
        this.record(s, remote ? { type: "you", text, via: "phone" } : { type: "you", text });
        if (remote) remote.did(t("부탁: {text}", { text: text.slice(0, 60) }));
        // 쉬는 중이거나 프로세스가 끝났으면 지난 대화에 이어서 다시 실행한다 (deliver 안에서)
        return this.deliver(s, text);
      }
      case "permission": {
        if (!s || typeof m.id !== "string") return;
        const c = s.asked.get(m.id);
        if (!c || !s.adapter?.running) return;   // 이미 답했거나, 서버가 다시 켜져 취소된 질문
        if (remote) {   // 휴대폰: "항상 허용" 없음, 위험한 일은 한 번 더 확인한 것만
          if (m.allow && c.level === "danger" && (m as any).sure !== true) return this.reply(ws, { t: "error", paneId: m.paneId, message: t("되돌리기 어려운 일이에요. 한 번 더 확인해 주세요.") });
          m.always = false;
          s.viaPhone.add(m.id);
          remote.did(t(m.allow ? "허용: {title}" : "거부: {title}", { title: c.title }));
        }
        s.asked.delete(m.id);
        // "항상 허용": 위험하지 않고 열쇠가 있는 것만 기억한다 (위험한 일은 화면이 보내도 무시)
        if (m.allow && m.always && c.ruleKey && c.level !== "danger") await this.remember(s, c);
        s.adapter.answerPermission(m.id, !!m.allow);
        return;
      }
      case "close":
        if (s) {
          this.map.delete(m.paneId);
          clearTimeout(s.saveTimer);
          await this.store?.deleteSession(m.paneId);
          await s.adapter?.stop();
          if (this.groups.some((g) => g.members.includes(m.paneId))) await this.setGroups(this.groups.map((g) => ({ ...g, members: g.members.filter((p) => p !== m.paneId) })));
        }
        return;
      case "title": {
        if (!s) return;
        s.title = cleanTitle(m.title);
        this.broadcast({ t: "opened", paneId: s.paneId, folder: s.folder, title: s.title });
        this.saveSoon(s);
        return;
      }
      case "move": {
        if (!s) return;
        const cwd = await insideHome(expand(String(m.folder ?? ""), this.homeDir), this.homeDir);
        if (cwd === s.cwd) return;
        const a = s.adapter; s.adapter = null; await a?.stop();
        s.cwd = cwd; s.folder = display(cwd, s.realHome); s.sessionId = undefined; s.lastRole = undefined; s.seen = {};
        this.record(s, { type: "note", text: t("{folder} 폴더로 옮겼어요. 다음 말부터 이 폴더에서 새 대화로 해요 (다른 창 소식은 같이 보내요).", { folder: s.folder }) });
        this.broadcast({ t: "opened", paneId: s.paneId, folder: s.folder, title: s.title });
        this.saveSoon(s);
        return;
      }
    }
  }

  /** 에이전트를 실행한다 (처음 열 때, 쉬던 창에 말을 보낼 때). 안 되면 이유를 돌려준다 */
  private async startAdapter(sess: Session, resumeId?: string): Promise<string | null> {
    // 어떤 에이전트인지: 알려진 목록 → 직접 추가한 ACP 에이전트
    const known = KNOWN_AGENTS.find((k) => k.id === sess.agent);
    const custom = known ? null : (await this.store?.load())?.customAgents.find((c) => c.id === sess.agent && c.link === "ACP");
    const spec = known ?? (custom ? { name: custom.name, cmd: custom.cmd, adapter: "acp" as const, args: [] as string[] } : null);
    if (!spec) return t("이 에이전트는 아직 대화로 연결할 수 없어요. (Terminal 연결은 나중에 해요)");
    const bin = await which(spec.cmd, this.pathEnv);
    if (!bin) return t("{name}를 이 컴퓨터에서 찾지 못했어요.", { name: spec.name });
    const adapter = this.makeAdapter(spec.adapter);
    // 로그인: API 키면 키체인에서 꺼내 넘기고, 구독이면 셸에 남은 키를 지운다
    const keyEnv = API_KEY_ENV[sess.agent];
    let env: Record<string, string> | undefined;
    if (sess.opts.auth === "api") {
      const key = keyEnv ? await getSecret(`apikey:${sess.agent}`, this.pathEnv).catch(() => null) : null;
      if (!key) return t("API 키가 없어요. 설정 → 에이전트에서 키를 넣거나, 로그인을 \"Subscription\"으로 바꿔 주세요.");
      env = { [keyEnv]: key };
    }
    sess.asked.clear();
    sess.adapter = adapter;
    adapter.on((e) => {
      if (sess.adapter !== adapter) return;   // 예전 프로세스의 늦은 소식은 버린다
      if (e.type === "session") sess.sessionId = e.id;
      if (e.type === "permission") return void this.onPermission(sess, e);
      // "확인 기다림"은 세션이 정한다: 자동 허용할 일인데 어댑터가 먼저 기다림을 보내는 일을 막는다
      if (e.type === "status" && e.status === "waiting") return;
      if (e.type === "status" && e.status === "done" && sess.asked.size) return this.record(sess, { type: "status", status: "waiting" });
      if (e.type === "permission-done" && sess.viaPhone.delete(e.id)) return this.record(sess, { ...e, via: "phone" });
      if (e.type === "permission-done" && sess.viaMsg?.delete(e.id)) return this.record(sess, { ...e, via: "messenger" });
      this.record(sess, e);
    });
    adapter.start({
      bin, args: spec.args, displayName: spec.name, cwd: sess.cwd, pathEnv: this.pathEnv, permMode: sess.runPerm = this.permFor(sess),
      instructions: buildInstructions(sess.opts.rules, sess.opts.visual),
      resumeId, model: sess.opts.model,
      env, unsetEnv: sess.opts.auth === "api" || !keyEnv ? [] : [keyEnv],
    });
    return null;
  }

  /** 권한 질문: 분류하고, 이 폴더에서 항상 허용한 일이면 바로 허용, 아니면 화면에 묻는다 */
  private async onPermission(s: Session, e: Extract<AgentEvent, { type: "permission" }>) {
    const c = classify(e.tool, e.input, s.cwd, s.realHome);
    // 검토 담당은 읽기만: 고치거나 실행하려는 질문은 묻지 않고 거절한다
    if (roleOf(this.groupOf(s.paneId), s.paneId) === "reviewer" && c.level !== "normal") {
      this.record(s, { type: "note", text: t("Reviewer라 거절했어요: {title}", { title: c.title }) });
      s.adapter?.answerPermission(e.id, false);
      return;
    }
    if (c.ruleKey && c.level !== "danger" && this.store) {
      const rules = await this.store.loadAllow();
      const hit = rules.find((r) => r.folder === s.cwd && r.key === c.ruleKey);
      if (hit) {
        this.record(s, { type: "auto-allowed", title: c.title, rule: hit.label });
        s.adapter?.answerPermission(e.id, true);
        return;
      }
    }
    s.asked.set(e.id, c);
    this.record(s, { ...e, level: c.level, title: c.title, plain: c.plain, reasons: c.reasons, cmd: c.cmd, canAlways: !!c.ruleKey && c.level !== "danger" && !!this.store });
    this.record(s, { type: "status", status: "waiting" });
  }

  private async remember(s: Session, c: Classified) {
    if (!this.store || !c.ruleKey) return;
    const rules = await this.store.loadAllow();
    if (rules.some((r) => r.folder === s.cwd && r.key === c.ruleKey)) return;
    const [tool, what] = c.ruleKey.split(/:(.*)/s);
    const label = tool === "Bash" ? t("\"{what}\" 명령 실행", { what }) : tool === "Write" ? t("파일 만들기") : tool === "Edit" ? t("파일 고치기") : tool.startsWith("Web") ? t("인터넷에서 찾아보기") : t("{tool} 쓰기", { tool });
    rules.push({ id: randomBytes(6).toString("hex"), folder: s.cwd, key: c.ruleKey, label, added: new Date().toISOString() });
    await this.store.saveAllow(rules);
  }

  /** 이벤트를 기록하고 모든 화면에 보낸다 */
  private record(s: Session, e: AgentEvent) {
    if ((e.type === "you" || e.type === "status") && e.at === undefined) e = { ...e, at: Date.now() };   // 보고서가 이 일을 가리키는 번호
    s.log.push(e);
    if (s.log.length > 2000) { s.log = compactLog(s.log); if (s.log.length > 2000) s.log.splice(0, s.log.length - 2000); }
    this.broadcast({ t: "event", paneId: s.paneId, e });
    this.saveSoon(s);
    if (e.type === "status") {
      s.status = e.status;
      void this.toMessenger(s, e.status);
      void this.onStatus(s, e.status).catch(() => {});
    }
    if (e.type === "usage") {   // 묶음 부탁에 쓴 토큰 (상한)
      const g = this.groupOf(s.paneId); const run = g && this.runs.get(g.id);
      if (run && run.step !== "stopped" && run.step !== "passed") { run.tokens += e.input + e.output + e.cacheWrite; this.announce(); }
    }
  }

  /** 끝남·확인 필요·문제를 메신저로 (연결된 채널이 있고, 설정에서 켜 둔 것만). 사실만 보낸다 */
  private async toMessenger(s: Session, status: string) {
    if (status === "working") { s.notified = undefined; s.workSince ??= Date.now(); return; }
    if (!this.notifier || !this.store || (status !== "done" && status !== "waiting" && status !== "error") || s.notified === status) return;
    s.notified = status;
    const since = s.workSince;
    if (status !== "waiting") s.workSince = undefined;
    const set = await this.store.loadSettings();
    if (status === "done" && set.notifyDone === false) return;
    if (status === "waiting" && set.notifyWait === false) return;
    const name = KNOWN_AGENTS.find((k) => k.id === s.agent)?.name ?? (await this.store.load()).customAgents.find((c) => c.id === s.agent)?.name ?? s.agent;
    if (status === "waiting") this.onWaiting?.([...this.map.values()].filter((x) => x.status === "waiting").length || 1, s.title || name);
    const base = this.linkBase?.();
    this.gather.push(noteFor(status as "done" | "waiting" | "error", {
      title: s.title, agent: name, folder: s.folder, waiting: s.asked.size || 1,
      ms: status === "done" && since ? Date.now() - since : undefined,
      url: base ? `${base}/#pane=${encodeURIComponent(s.paneId)}` : undefined,
      summary: set.notifySummary === true ? lastSaid(s.log) : undefined,   // 대화 내용이라 켠 사람만
      report: base && set.notifyReport === true ? reportLink(base, s.paneId, s.log) : undefined,
      pane: s.paneId,
      ask: s.asked.size === 1 ? [...s.asked].map(([id, c]) => ({ id, level: c.level, title: c.title }))[0] : undefined,
    }));
  }

  /* ---------- 메신저에서 (알림에 답장): 이미 열린 대화에 부탁 · 보통/주의 권한 답만. 휴대폰보다 좁다 ---------- */
  paneTitle(paneId: string): string | undefined {
    const s = this.map.get(paneId);
    return s ? s.title || KNOWN_AGENTS.find((k) => k.id === s.agent)?.name || s.agent : undefined;
  }
  /** 부탁 보내기. 못 보내면 그 이유 */
  async fromMessenger(paneId: string, text: string): Promise<string | null> {
    const s = this.map.get(paneId);
    if (!s) return t("이 대화는 닫혔어요. 두레에서 새로 시작해 주세요.");
    const body = text.replace(/\u0000/g, "").slice(0, 4000).trim();
    if (!body) return null;
    this.record(s, { type: "you", text: body, via: "messenger" });
    await this.deliver(s, body);
    return null;
  }
  /** 권한 답. 위험한 일·"항상 허용"은 메신저에서 할 수 없다 */
  answerFromMessenger(paneId: string, permId: string, allow: boolean): "ok" | "danger" | "gone" {
    const s = this.map.get(paneId);
    const c = s?.asked.get(permId);
    if (!s || !c || !s.adapter?.running) return "gone";
    if (allow && c.level === "danger") return "danger";
    s.asked.delete(permId);
    (s.viaMsg ??= new Set()).add(permId);
    s.adapter.answerPermission(permId, allow);
    return "ok";
  }

  /** 디스크 저장은 0.5초에 한 번만 (글이 흘러올 때마다 쓰지 않게) */
  private saveSoon(s: Session) {
    if (!this.store || s.saveTimer) return;
    s.saveTimer = setTimeout(() => { s.saveTimer = undefined; void this.save(s); }, 500);
  }
  private async save(s: Session) {
    if (!this.store || this.map.get(s.paneId) !== s) return;
    await this.store.saveSession(s.paneId, {
      paneId: s.paneId, agent: s.agent, folder: s.folder, title: s.title, cwd: s.cwd, realHome: s.realHome, sessionId: s.sessionId,
      opts: s.opts, log: compactLog(s.log), saved: new Date().toISOString(),
    }).catch(() => { /* 저장 실패해도 대화는 계속 */ });
  }

  async closeAll() {
    this.gather.close();
    const all = [...this.map.values()];
    for (const s of all) { clearTimeout(s.saveTimer); s.saveTimer = undefined; }
    await Promise.all(all.map((s) => this.save(s)));   // 끄기 전에 마지막 기록까지 저장
    await Promise.all(all.map((s) => s.adapter?.stop()));
    this.map.clear();
  }
}
