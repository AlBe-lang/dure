// 줄 단위 JSON-RPC로 말하는 CLI(Codex app-server, ACP 에이전트)를 띄우고 주고받는 공통 부분.
// 남이 만든 라이브러리 없이 필요한 만큼만: 요청(call)·알림(notify)·상대가 묻는 요청에 답하기(respond).
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnAgent, stopAgent } from "../proc.ts";
import { t } from "../i18n.ts";

export interface RpcOptions {
  bin: string; args: string[]; cwd: string; pathEnv: string;
  env?: Record<string, string>; unsetEnv?: string[];
  withVersion: boolean;   // ACP는 "jsonrpc":"2.0"을 붙이고, Codex app-server는 붙이지 않는다 (S2 확인)
}

export class RpcProc {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = "";
  private nextId = 1;
  private waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();
  private withVersion = false;
  stderr = "";
  stopping = false;
  onRequest: (method: string, id: string | number, params: any) => void = () => {};
  onNotify: (method: string, params: any) => void = () => {};
  onExit: (code: number | null) => void = () => {};
  onSpawnError: (err: Error) => void = () => {};

  get running(): boolean { return !!this.proc && this.proc.exitCode === null && !this.proc.killed; }

  start(o: RpcOptions) {
    this.withVersion = o.withVersion;
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: o.pathEnv, ...(o.env ?? {}) };
    for (const k of o.unsetEnv ?? []) delete env[k];
    const p = spawnAgent(o.bin, o.args, { cwd: o.cwd, env, stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
    this.proc = p;
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (d: string) => this.onData(d));
    p.stderr.setEncoding("utf8");
    p.stderr.on("data", (d: string) => { this.stderr = (this.stderr + d).slice(-4000); });
    p.on("error", (err) => this.onSpawnError(err));
    p.on("exit", (code) => {
      for (const w of this.waiting.values()) w.fail(new Error(t("에이전트가 꺼졌어요.")));
      this.waiting.clear();
      if (!this.stopping) this.onExit(code);
    });
  }

  private write(obj: Record<string, unknown>) {
    if (!this.running) throw new Error(t("에이전트가 꺼져 있어요."));
    this.proc!.stdin.write(JSON.stringify(this.withVersion ? { jsonrpc: "2.0", ...obj } : obj) + "\n");
  }
  call(method: string, params: unknown): Promise<any> {
    return new Promise((ok, fail) => {
      const id = this.nextId++;
      this.waiting.set(id, { ok, fail });
      try { this.write({ id, method, params }); } catch (e) { this.waiting.delete(id); fail(e as Error); }
    });
  }
  notify(method: string, params?: unknown) { this.write(params === undefined ? { method } : { method, params }); }
  respond(id: string | number, result: unknown) { this.write({ id, result }); }
  respondError(id: string | number, message: string) { this.write({ id, error: { code: -32601, message } }); }

  private onData(d: string) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m: any;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.method && m.id !== undefined && m.id !== null) { this.onRequest(m.method, m.id, m.params ?? {}); continue; }
      if (m.method) { this.onNotify(m.method, m.params ?? {}); continue; }
      const w = typeof m.id === "number" ? this.waiting.get(m.id) : undefined;
      if (!w) continue;
      this.waiting.delete(m.id);
      if (m.error) w.fail(new Error(String(m.error.message ?? t("에이전트가 요청을 거절했어요."))));
      else w.ok(m.result);
    }
  }

  async stop(): Promise<void> {
    if (!this.proc || !this.running) return;
    this.stopping = true;
    const p = this.proc;
    await new Promise<void>((done) => {
      const t = setTimeout(() => stopAgent(p), 1500);
      p.once("exit", () => { clearTimeout(t); done(); });
      p.stdin.end();
    });
  }
}

/** 에이전트가 보낸 오류 글을 화면에 보일 만큼 짧게 (JSON 안의 message가 있으면 그것만) */
export function shortError(raw: string): string {
  try { const j = JSON.parse(raw); const m = j?.error?.message ?? j?.message; if (typeof m === "string") return m.slice(0, 300); } catch { /* 글 그대로 */ }
  return raw.slice(0, 300);
}
