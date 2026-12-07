// ACP 어댑터 (Gemini/Antigravity·Kimi·OpenCode·직접 추가). Agent Client Protocol, 줄 단위 JSON-RPC 2.0.
// 파일·터미널 능력은 주지 않는다: 에이전트가 우리 서버를 통해 파일을 만지지 않고, 자기 권한 질문으로 묻게 한다.
import { basename } from "node:path";
import { RpcProc, shortError } from "./jsonrpc.ts";
import type { Adapter, AgentEvent, StartOptions } from "./types.ts";
import { t } from "../i18n.ts";

/** 우리 권한 방식 → ACP 모드 id 후보 (에이전트가 알려 준 모드 중 있는 것만 쓴다) */
const MODE_IDS: Record<StartOptions["permMode"], string[]> = {
  ask: ["default", "ask"], edits: ["accept-edits", "acceptEdits", "auto_edit"], auto: ["auto"], plan: ["plan"], machine: [],
};

/** ACP 도구 호출 → 우리 분류기(permissions.ts)가 아는 모양 */
export function toClassify(tc: any): { tool: string; input: Record<string, unknown> } {
  const raw = tc?.rawInput ?? tc?.args ?? {};
  const path = tc?.locations?.[0]?.path ?? raw.Path ?? raw.path ?? raw.file_path ?? raw.filePath;
  switch (tc?.kind) {
    case "edit": return { tool: "Write", input: { file_path: path ?? "" } };
    case "delete": return { tool: "Bash", input: { command: `rm ${path ?? ""}`, description: tc.title ?? "" } };
    case "move": return { tool: "Bash", input: { command: `mv ${path ?? ""}`, description: tc.title ?? "" } };
    case "execute": return { tool: "Bash", input: { command: String(raw.CommandLine ?? raw.command ?? tc.title ?? ""), description: String(raw.toolSummary ?? "") } };
    case "read": case "search": return { tool: "Read", input: { file_path: path ?? "" } };
    case "fetch": return { tool: "WebFetch", input: { url: raw.url ?? raw.Url ?? tc.title ?? "" } };
    default: return { tool: String(tc?.name ?? tc?.title ?? "도구"), input: raw };
  }
}

function toolLine(tc: any): string {
  const { tool, input } = toClassify(tc);
  const f = typeof input.file_path === "string" && input.file_path ? basename(input.file_path) : "";
  if (tool === "Write") return t("파일 쓰는 중: {file}", { file: f });
  if (tool === "Read") return f ? t("파일 읽는 중: {file}", { file: f }) : t("파일 찾는 중");
  if (tool === "Bash") return t("명령 실행: {cmd}", { cmd: String(input.description || input.command).slice(0, 80) });
  if (tool === "WebFetch") return t("인터넷에서 찾아보는 중");
  return `${String(tc?.title ?? tool).slice(0, 60)}`;
}

export class AcpAdapter implements Adapter {
  private rpc = new RpcProc();
  private listeners: ((e: AgentEvent) => void)[] = [];
  private ready: Promise<void> = Promise.resolve();
  private sessionId: string | null = null;
  private pending = new Map<string, { rpcId: string | number; options: any[] }>();
  private loading = false;          // session/load 중에는 지난 대화를 다시 보내 줘서 버린다 (S2)
  private firstPrefix = "";         // 공통 지시: 시스템 지시 자리가 없어 첫 말 앞에 한 번
  private lastWasText = false;
  private plan: { t: string; s: string }[] | null = null;
  private askNo = 0;
  private name = t("에이전트");

  get running(): boolean { return this.rpc.running; }
  on(l: (e: AgentEvent) => void) { this.listeners.push(l); }
  private emit(e: AgentEvent) { for (const l of this.listeners) l(e); }

  start(o: StartOptions): void {
    this.name = o.displayName ?? this.name;
    this.rpc.onSpawnError = (err) => this.emit({ type: "status", status: "error", message: t("{name}를 실행하지 못했어요: {error}", { name: this.name, error: err.message }) });
    this.rpc.onExit = (code) => this.emit(code === 0 ? { type: "status", status: "idle" }
      : { type: "status", status: "error", message: t("{name}가 멈췄어요 (코드 {code}). {detail}", { name: this.name, code: String(code), detail: this.rpc.stderr.trim().split("\n").slice(-2).join(" ") }).trim() });
    this.rpc.onNotify = (m, p) => { if (m === "session/update") this.handleUpdate(p.update ?? {}); };
    this.rpc.onRequest = (m, id, p) => this.handleRequest(m, id, p);
    this.rpc.start({ bin: o.bin, args: o.args ?? [], cwd: o.cwd, pathEnv: o.pathEnv, env: o.env, unsetEnv: o.unsetEnv, withVersion: true });
    // i18n? 에이전트에게 보내는 말
    if (!o.resumeId && o.instructions) this.firstPrefix = `[이 화면의 공통 지시. 답할 때 따르세요]\n${o.instructions}\n\n[부탁]\n`;
    this.ready = this.open(o).catch((e) => { this.emit({ type: "status", status: "error", message: t("{name}와 연결하지 못했어요: {error}", { name: this.name, error: shortError(e.message) }) }); throw e; });
    this.ready.catch(() => {});
    this.emit({ type: "status", status: "idle" });
  }

  private async open(o: StartOptions) {
    const init = await this.rpc.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    let res: any;
    if (o.resumeId && init?.agentCapabilities?.loadSession) {
      this.loading = true;
      try { res = await this.rpc.call("session/load", { sessionId: o.resumeId, cwd: o.cwd, mcpServers: [] }); this.sessionId = o.resumeId; }
      finally { this.loading = false; }
    } else {
      if (o.resumeId) this.emit({ type: "text", delta: t("(이 에이전트는 지난 대화를 이어 받지 못해서 새 대화로 시작해요)") + "\n" });
      res = await this.rpc.call("session/new", { cwd: o.cwd, mcpServers: [] });
      this.sessionId = res?.sessionId ?? null;
    }
    if (this.sessionId) this.emit({ type: "session", id: this.sessionId });
    // 권한 방식: 에이전트가 알려 준 모드 중 맞는 것으로
    const modes: string[] = (res?.modes?.availableModes ?? []).map((m: any) => m.id);
    const want = MODE_IDS[o.permMode].find((id) => modes.includes(id));
    if (want && want !== res?.modes?.currentModeId) await this.rpc.call("session/set_mode", { sessionId: this.sessionId, modeId: want }).catch(() => {});
    if (o.model) await this.rpc.call("session/set_model", { sessionId: this.sessionId, modelId: o.model }).catch(() => {});
  }

  send(text: string): void {
    this.emit({ type: "status", status: "working" });
    this.lastWasText = false;
    this.plan = null;
    const body = this.firstPrefix + text;
    this.firstPrefix = "";
    this.ready.then(() => this.rpc.call("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text: body }] }))
      .then((r: any) => {
        const u = r?.usage;
        if (this.plan) {   // 계획 → 흐름도 블록 (모델이 따로 쓰지 않아도 그림이 나옴, 토큰 0)
          this.emit({ type: "message-start" });
          this.emit({ type: "text", delta: "```dure-flow\n" + JSON.stringify({ steps: this.plan }) + "\n```\n" });
          this.plan = null;
        }
        if (u) this.emit({ type: "usage", input: Math.max(0, (u.inputTokens ?? 0) - (u.cachedReadTokens ?? 0)), output: u.outputTokens ?? 0, cacheWrite: u.cachedWriteTokens ?? 0, cacheRead: u.cachedReadTokens ?? 0 });
        if (r?.stopReason === "refusal") this.emit({ type: "status", status: "error", message: t("{name}가 이 부탁은 할 수 없다고 했어요.", { name: this.name }) });
        else this.emit({ type: "status", status: this.pending.size ? "waiting" : "done" });
      })
      .catch((e) => this.emit({ type: "status", status: "error", message: t("{name}에 보내지 못했어요: {error}", { name: this.name, error: shortError(e.message) }) }));
  }

  answerPermission(id: string, allow: boolean): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    const opt = p.options.find((o) => o.kind === (allow ? "allow_once" : "reject_once")) ?? p.options.find((o) => String(o.kind).startsWith(allow ? "allow" : "reject"));
    try { this.rpc.respond(p.rpcId, { outcome: opt ? { outcome: "selected", optionId: opt.optionId } : { outcome: "cancelled" } }); } catch { /* 꺼짐 */ }
    this.emit({ type: "permission-done", id, allow });
    this.emit({ type: "status", status: this.pending.size ? "waiting" : "working" });
  }

  stop(): Promise<void> { return this.rpc.stop(); }

  handleRequest(method: string, rpcId: string | number, p: any) {
    // i18n? 에이전트에게 보내는 말
    if (method !== "session/request_permission") { try { this.rpc.respondError(rpcId, "이 화면에서는 지원하지 않는 요청이에요."); } catch { /* */ } return; }
    const { tool, input } = toClassify(p.toolCall);
    const id = `acp-${++this.askNo}`;
    this.pending.set(id, { rpcId, options: Array.isArray(p.options) ? p.options : [] });
    this.emit({ type: "permission", id, tool, input });
    if (this.pending.has(id)) this.emit({ type: "status", status: "waiting" });
  }

  /** session/update → 공통 이벤트 */
  handleUpdate(u: any) {
    if (this.loading) return;
    switch (u.sessionUpdate) {
      case "agent_message_chunk": {
        const t = u.content?.type === "text" ? String(u.content.text ?? "") : "";
        if (!t) return;
        if (!this.lastWasText) this.emit({ type: "message-start" });
        this.lastWasText = true;
        this.emit({ type: "text", delta: t });
        return;
      }
      case "tool_call":
        this.lastWasText = false;
        this.emit({ type: "tool", name: toClassify(u).tool, summary: toolLine(u) });
        return;
      case "plan": {
        // 에이전트의 계획: 바뀔 때마다 다시 오므로 마지막 것만 기억했다가 한 차례가 끝날 때 흐름도로 한 번 그린다
        const S: Record<string, string> = { completed: "done", in_progress: "doing", pending: "todo" };
        const steps = (u.entries ?? []).map((e: any) => ({ t: String(e.content ?? "").slice(0, 80), s: S[e.status] ?? "todo" })).filter((s: any) => s.t);
        if (steps.length) this.plan = steps;
        return;
      }
    }
  }
}
