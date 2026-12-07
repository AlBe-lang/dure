// 가짜 Claude Code: 실제 Claude의 stream-json 모양(S1 기록)대로 답한다. 토큰을 쓰지 않는 시험용.
// - 받은 말에 "파일"이 있으면 Write 권한을 묻고, 허용하면 작업 폴더에 hello.txt를 실제로 만든다
// - "흐름"이 있으면 dure-flow 블록을 섞어 답한다
// - FAKE_ARGS_FILE이 있으면 받은 실행 인자를 그 파일에 적는다
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("9.9.9 (가짜 Claude)"); process.exit(0); }
if (process.env.FAKE_ARGS_FILE) writeFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(args));
if (process.env.FAKE_ENV_FILE) writeFileSync(process.env.FAKE_ENV_FILE, JSON.stringify({ ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null }));
const resume = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null;
const SESSION = resume ?? "11111111-2222-3333-4444-555555555555";
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let inited = false;
let reqNo = 0;
const waiting = new Map<string, (r: any) => void>();
const queue: string[] = [];
let busy = false;

async function say(text: string) {
  out({ type: "stream_event", event: { type: "message_start" } });
  for (let i = 0; i < text.length; i += 6) {
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: text.slice(i, i + 6) } } });
    await sleep(5);
  }
  out({ type: "assistant", message: { content: [{ type: "text", text }] } });
}

async function turn(full: string) {
  const text = full.includes("[부탁]\n") ? full.split("[부탁]\n").pop()! : full;   // 묶음 소식·역할 줄은 부탁이 아님
  if (!inited) { out({ type: "system", subtype: "init", session_id: SESSION, cwd: process.cwd(), permissionMode: "default" }); inited = true; }
  const bashAsk = text.includes("설치") ? { command: "npm install", description: "필요한 부품 설치" }
    : text.includes("지워") ? { command: "rm -rf dist", description: "dist 폴더 지우기" } : null;
  if (bashAsk) {
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu2", name: "Bash", input: bashAsk }] } });
    const id = `req-${++reqNo}`;
    out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input: bashAsk } });
    const r = await new Promise<any>((ok) => waiting.set(id, ok));
    await say(r.response?.behavior === "allow" ? "실행했어요." : "거부하셔서 실행하지 않았어요.");
  } else if (text.includes("파일")) {
    const file = join(process.cwd(), "hello.txt");
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Write", input: { file_path: file, content: "안녕" } }] } });
    const id = `req-${++reqNo}`;
    out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Write", input: { file_path: file, content: "안녕" } } });
    const r = await new Promise<any>((ok) => waiting.set(id, ok));
    if (r.response?.behavior === "allow") { writeFileSync(file, "안녕"); await say("hello.txt를 만들었어요."); }
    else await say("거부하셔서 만들지 않았어요.");
  } else if (text.includes("흐름")) {
    await say('이렇게 할게요.\n```dure-flow\n{"steps":[{"t":"준비","s":"done"},{"t":"만들기","s":"doing"}]}\n```\n끝.');
  } else {
    await say(`알겠어요: ${text}`);
  }
  out({ type: "result", subtype: "success", session_id: SESSION, usage: { input_tokens: 4, output_tokens: 12, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000 } });
}

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) await turn(queue.shift()!);
  busy = false;
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let m: any; try { m = JSON.parse(line); } catch { return; }
  if (m.type === "control_response") { const id = m.response?.request_id; waiting.get(id)?.(m.response); waiting.delete(id); return; }
  if (m.type === "user") { queue.push(m.message?.content?.[0]?.text ?? ""); pump(); }
}).on("close", () => process.exit(0));
