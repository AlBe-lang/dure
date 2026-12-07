// 가짜 Codex (`codex app-server`): S2에서 기록한 JSON-RPC 모양(test/fixtures/s2-codex-run.json)대로 답한다. 토큰을 쓰지 않는다.
// - "파일"이 있으면 명령 실행 허락을 묻고(printf … > hello.txt), 허용하면 실제로 만든다
// - "지워"면 rm -rf dist 허락을 묻는다
// - "[검토 요청]"을 받으면 dure-review 명세로 답한다 (부탁에 "통과"가 있으면 ok)
// - FAKE_ARGS_FILE에 실행 인자, FAKE_RPC_FILE에 받은 요청(method·params)을 적는다
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("codex-cli 9.9.9 (가짜)"); process.exit(0); }
if (process.env.FAKE_ARGS_FILE) writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(args));
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let thread = "019a0000-0000-7000-8000-000000000001";
let reqNo = 0, turnNo = 0;
const waiting = new Map<number, (r: any) => void>();

async function say(text: string, turnId: string) {
  out({ method: "item/started", params: { item: { type: "agentMessage", id: `msg-${turnId}`, text: "" }, threadId: thread, turnId } });
  for (let i = 0; i < text.length; i += 5) { out({ method: "item/agentMessage/delta", params: { threadId: thread, turnId, itemId: `msg-${turnId}`, delta: text.slice(i, i + 5) } }); await sleep(3); }
  out({ method: "item/completed", params: { item: { type: "agentMessage", id: `msg-${turnId}`, text }, threadId: thread, turnId } });
}
async function ask(command: string, reason: string, turnId: string): Promise<boolean> {
  const itemId = `exec-${turnId}`;
  out({ method: "item/started", params: { item: { type: "commandExecution", id: itemId, command: `/bin/zsh -lc "${command}"`, cwd: process.cwd(), status: "inProgress", commandActions: [] }, threadId: thread, turnId } });
  const id = reqNo++;
  out({ method: "item/commandExecution/requestApproval", id, params: { kind: "command", threadId: thread, turnId, itemId, startedAtMs: Date.now(), reason, command: `/bin/zsh -lc "${command}"`, cwd: process.cwd() } });
  const r = await new Promise<any>((ok) => waiting.set(id, ok));
  return r?.decision === "accept";
}

async function turn(text: string, turnId: string) {
  out({ method: "turn/started", params: { threadId: thread, turn: { id: turnId, status: "inProgress" } } });
  if (text.includes("[검토 요청]")) {
    // 검토 담당 흉내: 부탁에 "통과"가 있으면 고칠 것 없음, 아니면 하나
    const ok = text.includes("통과");
    await say("검토했어요.\n```dure-review\n" + JSON.stringify({ ok, fixes: ok ? [] : ["제목을 한국어로 바꿔 주세요"] }) + "\n```", turnId);
  } else if (text.includes("파일")) {
    if (await ask("printf '안녕' > hello.txt", "이 폴더에 hello.txt를 만들까요?", turnId)) { writeFileSync(join(process.cwd(), "hello.txt"), "안녕"); await say("hello.txt를 만들었어요.", turnId); }
    else await say("승인이 거부되어 만들지 못했어요.", turnId);
  } else if (text.includes("지워")) {
    await say((await ask("rm -rf dist", "dist 폴더를 지울까요?", turnId)) ? "지웠어요." : "거부하셔서 지우지 않았어요.", turnId);
  } else await say(`알겠어요: ${text.split("\n").pop()}`, turnId);
  out({ method: "thread/tokenUsage/updated", params: { threadId: thread, turnId, tokenUsage: { last: { inputTokens: 1200, cachedInputTokens: 1000, outputTokens: 30, cacheWriteInputTokens: 0 }, total: {} } } });
  out({ method: "turn/completed", params: { threadId: thread, turn: { id: turnId, status: "completed", items: [] } } });
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let m: any; try { m = JSON.parse(line); } catch { return; }
  if (process.env.FAKE_RPC_FILE && m.method) appendFileSync(process.env.FAKE_RPC_FILE, JSON.stringify({ method: m.method, params: m.params }) + "\n");
  if (m.id !== undefined && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  switch (m.method) {
    case "initialize": return out({ id: m.id, result: { userAgent: "fake", codexHome: "/tmp", platformFamily: "unix", platformOs: "macos" } });
    case "config/read": return out({ id: m.id, result: { config: { mcp_servers: { notion: {}, figma: {} } }, origins: {} } });
    case "model/list": return out({ id: m.id, result: { data: [{ id: "fake-big", isDefault: false }, { id: "fake-luna", isDefault: true }] } });
    case "thread/start": out({ id: m.id, result: { thread: { id: thread } } }); return out({ method: "thread/started", params: { thread: { id: thread } } });
    case "thread/resume": thread = m.params.threadId; return out({ id: m.id, result: { thread: { id: thread } } });
    case "turn/start": { const turnId = `turn-${++turnNo}`; out({ id: m.id, result: { turn: { id: turnId, status: "inProgress" } } }); return turn(m.params.input?.[0]?.text ?? "", turnId); }
  }
}).on("close", () => process.exit(0));
