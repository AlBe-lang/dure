// 가짜 ACP 에이전트 (`agy acp` 흉내): S2 기록(test/fixtures/s2-acp-run.json) 모양대로 답한다. 토큰을 쓰지 않는다.
// - "파일": write_file(kind edit) 허락을 묻고, 허용하면 hello.txt를 실제로 만든다
// - "계획": plan 알림을 세 번 보낸다 (마지막 상태만 흐름도로 그려져야 함)
// - session/load: 지난 대화를 다시 보내 준다 (어댑터가 버려야 함)
// - FAKE_RPC_FILE에 받은 요청을 적는다
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv.includes("--version")) { console.log("9.9.9"); process.exit(0); }
const out = (o: any) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let session = "aaaaaaaa-1111-2222-3333-444444444444";
let reqNo = 0;
const waiting = new Map<string, (r: any) => void>();
const upd = (update: any) => out({ method: "session/update", params: { sessionId: session, update } });
const MODES = { currentModeId: "default", availableModes: ["default", "accept-edits", "auto", "plan"].map((id) => ({ id, name: id })) };

async function text(t: string) { for (let i = 0; i < t.length; i += 6) { upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: t.slice(i, i + 6) } }); await sleep(3); } }

async function prompt(id: any, t: string) {
  if (t.includes("파일")) {
    const file = join(process.cwd(), "hello.txt");
    const tc = { toolCallId: "call_1", name: "write_file", kind: "edit", title: "File hello.txt", status: "pending", locations: [{ path: file }], rawInput: { Path: file, Content: "안녕" } };
    upd({ sessionUpdate: "tool_call", ...tc, status: "in_progress" });
    const rid = String(++reqNo);   // S2: 요청 id가 문자열
    out({ method: "session/request_permission", id: rid, params: { sessionId: session, toolCall: { sessionUpdate: "tool_call", ...tc }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
    const r = await new Promise<any>((ok) => waiting.set(rid, ok));
    if (r?.outcome?.optionId === "allow") { writeFileSync(file, "안녕"); await text("hello.txt 파일을 만들었어요."); }
    else await text("거부하셔서 만들지 않았어요.");
  } else if (t.includes("계획")) {
    const e = (s: string[]) => upd({ sessionUpdate: "plan", entries: [{ content: "준비", status: s[0] }, { content: "만들기", status: s[1] }] });
    e(["in_progress", "pending"]); e(["completed", "in_progress"]); e(["completed", "completed"]);
    await text("계획대로 끝냈어요.");
  } else await text(`알겠어요: ${t.split("\n").pop()}`);
  out({ id, result: { stopReason: "end_turn", usage: { inputTokens: 900, outputTokens: 20, cachedReadTokens: 700, cachedWriteTokens: 0 } } });
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let m: any; try { m = JSON.parse(line); } catch { return; }
  if (process.env.FAKE_RPC_FILE && m.method) appendFileSync(process.env.FAKE_RPC_FILE, JSON.stringify({ method: m.method, params: m.params }) + "\n");
  if (m.id !== undefined && !m.method) { waiting.get(String(m.id))?.(m.result); waiting.delete(String(m.id)); return; }
  switch (m.method) {
    case "initialize": return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    case "session/new": return out({ id: m.id, result: { sessionId: session, modes: MODES } });
    case "session/load":
      session = m.params.sessionId;
      upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "예전 부탁" } });
      upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "예전 답 (다시 보이면 안 됨)" } });
      return out({ id: m.id, result: { modes: MODES } });
    case "session/set_mode": case "session/set_model": return out({ id: m.id, result: {} });
    case "session/prompt": return prompt(m.id, m.params.prompt?.[0]?.text ?? "");
    default: if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: "no" } });
  }
}).on("close", () => process.exit(0));
