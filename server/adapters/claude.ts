// Claude Code 어댑터 (전용 연결).
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnAgent, stopAgent } from "../proc.ts";
import { basename } from "node:path";
import type { Adapter, AgentEvent, StartOptions } from "./types.ts";
import { t } from "../i18n.ts";

const PERM_FLAG: Record<StartOptions["permMode"], string | null> = {
  ask: "manual", edits: "acceptEdits", auto: "auto", plan: "plan", machine: null,
};

export function claudeArgs(o: StartOptions): string[] {
  const a = [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--permission-prompts", "host", "--permission-prompt-tool", "stdio",
    "--strict-mcp-config",                                // 이 컴퓨터의 MCP 도구를 모두 불러오지 않게 (S1: 도구 316개·토큰 3배)
  ];
  const pm = PERM_FLAG[o.permMode];
  if (pm) a.push("--permission-mode", pm, "--setting-sources", "project,local");   // 전역 자동 허용 규칙이 카드를 건너뛰지 않게
  if (o.instructions) a.push("--append-system-prompt", o.instructions);
  if (o.resumeId) a.push("--resume", o.resumeId);
  if (o.model) a.push("--model", o.model);
  return a;
}

/** 도구 사용을 쉬운 말 한 줄로 */
// 도구 진행 글 (화면에 보임). groups.ts changedFiles는 글이 아니라 도구 종류(name)로 판단한다
export function toolSummary(name: string, input: Record<string, unknown>): { summary: string; file?: string } {
  const file = typeof input.file_path === "string" ? input.file_path : typeof input.path === "string" ? input.path : undefined;
  const short = file ? basename(file) : "";
  switch (name) {
    case "Read": return { summary: t("파일 읽는 중: {file}", { file: short }), file };
    case "Write": return { summary: t("파일 쓰는 중: {file}", { file: short }), file };
    case "Edit": case "MultiEdit": return { summary: t("파일 고치는 중: {file}", { file: short }), file };
    case "Bash": return { summary: t("명령 실행: {cmd}", { cmd: String(input.description ?? input.command ?? "").slice(0, 80) }) };
    case "Glob": case "Grep": return { summary: t("파일 찾는 중") };
    case "WebFetch": case "WebSearch": return { summary: t("인터넷에서 찾아보는 중") };
    case "TodoWrite": return { summary: t("할 일 정리하는 중") };
    default: return { summary: t("{tool} 쓰는 중", { tool: name }) };
  }
}

export class ClaudeAdapter implements Adapter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private listeners: ((e: AgentEvent) => void)[] = [];
  private buf = "";
  private stderr = "";
  private pending = new Map<string, Record<string, unknown>>();   // 권한 질문 id → 원래 input
  private stopping = false;

  get running(): boolean { return !!this.proc && this.proc.exitCode === null; }
  on(l: (e: AgentEvent) => void) { this.listeners.push(l); }
  private emit(e: AgentEvent) { for (const l of this.listeners) l(e); }

  start(o: StartOptions): void {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: o.pathEnv, ...(o.env ?? {}) };
    for (const k of o.unsetEnv ?? []) delete env[k];
    const p = spawnAgent(o.bin, claudeArgs(o), { cwd: o.cwd, env, stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
    this.proc = p;
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (d: string) => this.onData(d));
    p.stderr.setEncoding("utf8");
    p.stderr.on("data", (d: string) => { this.stderr = (this.stderr + d).slice(-4000); });
    p.on("error", (err) => this.emit({ type: "status", status: "error", message: t("Claude를 실행하지 못했어요: {error}", { error: err.message }) }));
    p.on("exit", (code) => {
      if (this.stopping) return;
      if (code !== 0) this.emit({ type: "status", status: "error", message: t("Claude가 멈췄어요 (코드 {code}). {detail}", { code: String(code), detail: this.stderr.trim().split("\n").slice(-2).join(" ") }).trim() });
      else this.emit({ type: "status", status: "idle" });
    });
    this.emit({ type: "status", status: "idle" });
  }

  private write(obj: unknown) {
    if (!this.running) { this.emit({ type: "status", status: "error", message: t("Claude가 꺼져 있어요. 창을 다시 열어 주세요.") }); return; }
    this.proc!.stdin.write(JSON.stringify(obj) + "\n");
  }

  send(text: string): void {
    this.emit({ type: "status", status: "working" });
    this.write({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
  }

  answerPermission(id: string, allow: boolean, message?: string): void {
    const input = this.pending.get(id);
    if (!input) return;
    this.pending.delete(id);
    const response = allow
      ? { behavior: "allow", updatedInput: input }
      // i18n? 에이전트에게 보내는 말 (거부 이유)
      : { behavior: "deny", message: message ?? "사용자가 거부했어요. 그 일은 하지 말고, 다른 방법이 필요하면 먼저 물어보세요." };
    this.write({ type: "control_response", response: { subtype: "success", request_id: id, response } });
    this.emit({ type: "permission-done", id, allow });
    this.emit({ type: "status", status: this.pending.size ? "waiting" : "working" });
  }

  async stop(): Promise<void> {
    if (!this.proc || !this.running) return;
    this.stopping = true;
    const p = this.proc;
    await new Promise<void>((done) => {
      const t = setTimeout(() => { stopAgent(p); }, 2000);
      p.once("exit", () => { clearTimeout(t); done(); });
      p.stdin.end();
    });
  }

  private onData(d: string) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: any;
      try { msg = JSON.parse(line); } catch { continue; }
      this.handle(msg);
    }
  }

  /** stream-json 한 줄 → 공통 이벤트 (S1 기록 기준) */
  handle(msg: any) {
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init" && msg.session_id) this.emit({ type: "session", id: msg.session_id });
        return;
      case "stream_event": {
        const ev = msg.event ?? {};
        if (ev.type === "message_start") this.emit({ type: "message-start" });
        else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) this.emit({ type: "text", delta: ev.delta.text });
        return;
      }
      case "assistant":
        for (const c of msg.message?.content ?? []) {
          if (c.type === "tool_use") this.emit({ type: "tool", name: c.name, ...toolSummary(c.name, c.input ?? {}) });
        }
        return;
      case "control_request": {
        const r = msg.request ?? {};
        if (r.subtype === "can_use_tool") {
          this.pending.set(msg.request_id, r.input ?? {});
          this.emit({ type: "permission", id: msg.request_id, tool: r.tool_name, input: r.input ?? {} });
          if (this.pending.has(msg.request_id)) this.emit({ type: "status", status: "waiting" });   // 자동 허용됐으면 기다리지 않음
        }
        return;
      }
      case "result": {
        const u = msg.usage ?? {};
        this.emit({ type: "usage", input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 });
        if (msg.session_id) this.emit({ type: "session", id: msg.session_id });
        this.emit(msg.is_error || (msg.subtype && msg.subtype !== "success")
          ? { type: "status", status: "error", message: String(msg.result ?? t("Claude가 일을 끝내지 못했어요.")) }
          : { type: "status", status: this.pending.size ? "waiting" : "done" });
        return;
      }
    }
  }
}
