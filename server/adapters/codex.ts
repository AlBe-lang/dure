// Codex 어댑터 (전용 연결). `codex app-server`(JSON-RPC)와 주고받는다.
import { basename } from "node:path";
import { RpcProc, shortError } from "./jsonrpc.ts";
import type { Adapter, AgentEvent, StartOptions } from "./types.ts";
import { t } from "../i18n.ts";

/** 권한 방식 → Codex 승인 정책 + 샌드박스. machine이면 둘 다 주지 않는다 */
export const CODEX_PERM: Record<StartOptions["permMode"], { approvalPolicy: string; sandbox: string } | null> = {
  ask: { approvalPolicy: "on-request", sandbox: "read-only" },        // 읽기는 그냥, 쓰기는 모두 물음
  edits: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
  auto: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  plan: { approvalPolicy: "never", sandbox: "read-only" },
  machine: null,
};

/** `/bin/zsh -lc "printf '안녕' > hello.txt"` → `printf '안녕' > hello.txt` (분류·표시용) */
export function unwrapShell(cmd: string): string {
  const m = cmd.match(/^\S*\/(?:ba|z)?sh\s+-l?c\s+(["'])([\s\S]*)\1$/);
  return m ? m[2] : cmd;
}

/** 이 컴퓨터의 MCP 도구·플러그인을 끄는 설정 (S2: 안 끄면 사용자 MCP가 모두 켜짐) */
export function mcpOffConfig(names: string[]) {
  return { mcp_servers: Object.fromEntries(names.map((n) => [n, { enabled: false }])), features: { apps: false, plugins: false } };
}

type Ask = { method: string; tool: string; input: Record<string, unknown> };

export class CodexAdapter implements Adapter {
  private rpc = new RpcProc();
  private listeners: ((e: AgentEvent) => void)[] = [];
  private ready: Promise<void> = Promise.resolve();
  private threadId: string | null = null;
  private pending = new Map<string, { rpcId: string | number; ask: Ask }>();
  private items = new Map<string, any>();   // itemId → item (파일 바꾸기 질문에 경로를 붙이려고)
  private askNo = 0;

  get running(): boolean { return this.rpc.running; }
  on(l: (e: AgentEvent) => void) { this.listeners.push(l); }
  private emit(e: AgentEvent) { for (const l of this.listeners) l(e); }

  start(o: StartOptions): void {
    this.rpc.onSpawnError = (err) => this.emit({ type: "status", status: "error", message: t("Codex를 실행하지 못했어요: {error}", { error: err.message }) });
    this.rpc.onExit = (code) => this.emit(code === 0 ? { type: "status", status: "idle" }
      : { type: "status", status: "error", message: t("Codex가 멈췄어요 (코드 {code}). {detail}", { code: String(code), detail: this.rpc.stderr.trim().split("\n").slice(-2).join(" ") }).trim() });
    this.rpc.onNotify = (m, p) => this.handleNotify(m, p);
    this.rpc.onRequest = (m, id, p) => this.handleRequest(m, id, p);
    this.rpc.start({ bin: o.bin, args: ["app-server"], cwd: o.cwd, pathEnv: o.pathEnv, env: o.env, unsetEnv: o.unsetEnv, withVersion: false });
    this.ready = this.open(o).catch((e) => { this.emit({ type: "status", status: "error", message: t("Codex와 연결하지 못했어요: {error}", { error: shortError(e.message) }) }); throw e; });
    this.ready.catch(() => {});
    this.emit({ type: "status", status: "idle" });
  }

  private async open(o: StartOptions) {
    await this.rpc.call("initialize", { clientInfo: { name: "dure", version: "0.2.0" } });
    this.rpc.notify("initialized");
    const perm = CODEX_PERM[o.permMode];
    const params: Record<string, unknown> = { cwd: o.cwd };
    if (perm) {
      Object.assign(params, perm);
      // 이 컴퓨터의 MCP·플러그인을 끈다 (Claude의 --strict-mcp-config와 같은 이유)
      const cfg = await this.rpc.call("config/read", {}).catch(() => null);
      params.config = mcpOffConfig(Object.keys(cfg?.config?.mcp_servers ?? {}));
    }
    // 모델: 고르지 않았으면 Codex가 알려 주는 기본 모델 (사용자 config의 모델이 요금제에서 막힐 수 있음, S2)
    let model = o.model;
    if (!model && perm) {
      const list = await this.rpc.call("model/list", {}).catch(() => null);
      model = list?.data?.find((m: any) => m.isDefault)?.id;
    }
    if (model) params.model = model;
    if (o.resumeId) {
      const r = await this.rpc.call("thread/resume", { threadId: o.resumeId, ...params });
      this.threadId = r?.thread?.id ?? o.resumeId;
    } else {
      if (o.instructions) params.developerInstructions = o.instructions;
      const r = await this.rpc.call("thread/start", params);
      this.threadId = r?.thread?.id ?? null;
    }
    if (this.threadId) this.emit({ type: "session", id: this.threadId });
  }

  send(text: string): void {
    this.emit({ type: "status", status: "working" });
    this.ready.then(() => this.rpc.call("turn/start", { threadId: this.threadId, input: [{ type: "text", text }] }))
      .catch((e) => this.emit({ type: "status", status: "error", message: t("Codex에 보내지 못했어요: {error}", { error: shortError(e.message) }) }));
  }

  answerPermission(id: string, allow: boolean): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    try { this.rpc.respond(p.rpcId, { decision: allow ? "accept" : "decline" }); } catch { /* 꺼짐 */ }
    this.emit({ type: "permission-done", id, allow });
    this.emit({ type: "status", status: this.pending.size ? "waiting" : "working" });
  }

  stop(): Promise<void> { return this.rpc.stop(); }

  /** Codex가 묻는 요청 → 권한 질문 */
  handleRequest(method: string, rpcId: string | number, p: any) {
    let ask: Ask | null = null;
    if (method === "item/commandExecution/requestApproval" || method === "execCommandApproval") {
      const command = unwrapShell(String(p.command ?? (Array.isArray(p.command) ? p.command.join(" ") : "")));
      ask = { method, tool: "Bash", input: { command, description: p.reason ?? "" } };
    } else if (method === "item/fileChange/requestApproval" || method === "applyPatchApproval") {
      const item = this.items.get(p.itemId);
      const ch = item?.changes?.[0];
      const file = ch?.path ?? (p.grantRoot ? String(p.grantRoot) : "");
      ask = { method, tool: ch?.kind?.type === "add" ? "Write" : "Edit", input: { file_path: file, description: p.reason ?? "" } };
    }
    // i18n? 에이전트에게 보내는 말
    if (!ask) { try { this.rpc.respondError(rpcId, "이 화면에서는 지원하지 않는 요청이에요."); } catch { /* */ } return; }
    const id = `cx-${++this.askNo}`;
    this.pending.set(id, { rpcId, ask });
    this.emit({ type: "permission", id, tool: ask.tool, input: ask.input });
    if (this.pending.has(id)) this.emit({ type: "status", status: "waiting" });
  }

  /** Codex 알림 → 공통 이벤트 (S2 기록 기준) */
  handleNotify(method: string, p: any) {
    switch (method) {
      case "thread/started": if (p.thread?.id) { this.threadId = p.thread.id; this.emit({ type: "session", id: p.thread.id }); } return;
      case "item/started": {
        const it = p.item ?? {};
        if (it.id) this.items.set(it.id, it);
        if (it.type === "agentMessage") this.emit({ type: "message-start" });
        else if (it.type === "commandExecution") this.emit({ type: "tool", name: "Bash", summary: t("명령 실행: {cmd}", { cmd: unwrapShell(String(it.command ?? "")).slice(0, 80) }) });
        else if (it.type === "fileChange") { const f = it.changes?.[0]?.path; this.emit({ type: "tool", name: "Edit", summary: t("파일 고치는 중: {file}", { file: f ? basename(f) : "" }), file: f }); }
        else if (it.type === "webSearch") this.emit({ type: "tool", name: "WebSearch", summary: t("인터넷에서 찾아보는 중") });
        return;
      }
      case "item/agentMessage/delta": if (p.delta) this.emit({ type: "text", delta: String(p.delta) }); return;
      case "thread/tokenUsage/updated": {
        const u = p.tokenUsage?.last ?? {};
        const cached = u.cachedInputTokens ?? 0;
        this.emit({ type: "usage", input: Math.max(0, (u.inputTokens ?? 0) - cached), output: u.outputTokens ?? 0, cacheWrite: u.cacheWriteInputTokens ?? 0, cacheRead: cached });
        return;
      }
      case "turn/completed": {
        const turn = p.turn ?? {};
        if (turn.status === "failed") this.emit({ type: "status", status: "error", message: t("Codex가 일을 끝내지 못했어요: {error}", { error: shortError(String(turn.error?.message ?? "")) }) });
        else this.emit({ type: "status", status: this.pending.size ? "waiting" : "done" });
        this.items.clear();
        return;
      }
    }
  }
}
