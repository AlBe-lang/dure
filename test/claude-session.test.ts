// M2: Claude 어댑터와 세션. 가짜 Claude(test/fake-agents/fake-claude.ts)로 토큰 없이 시험한다.
import { fakeNode } from "./helpers/fake.ts";
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { claudeArgs, toolSummary } from "../server/adapters/claude.ts";
import { buildInstructions } from "../server/blocks.ts";
import { startServer, type Running } from "../server/main.ts";

const root = mkdtempSync(join(tmpdir(), "dure-test-"));
const home = join(root, "home"); const bin = join(root, "bin"); const argsFile = join(root, "args.json");
mkdirSync(join(home, "에이전트작업", "빵집"), { recursive: true }); mkdirSync(bin);
const fake = join(import.meta.dirname, "fake-agents", "fake-claude.ts");
fakeNode(bin, "claude", fake, { env: { FAKE_ARGS_FILE: argsFile } });

describe("Claude 실행 옵션", () => {
  const base = { bin: "x", cwd: "/", pathEnv: "", instructions: "지시" };
  test("매번 묻기: manual + 전역 설정 빼기 + MCP 막기 + 권한 질문은 우리에게", () => {
    const a = claudeArgs({ ...base, permMode: "ask" });
    for (const f of ["--permission-prompt-tool", "stdio", "--strict-mcp-config", "--permission-mode", "manual", "--setting-sources", "project,local", "--append-system-prompt", "지시"]) assert.ok(a.includes(f), f);
  });
  test("권한 방식 대응", () => {
    assert.ok(claudeArgs({ ...base, permMode: "edits" }).includes("acceptEdits"));
    assert.ok(claudeArgs({ ...base, permMode: "plan" }).includes("plan"));
    const m = claudeArgs({ ...base, permMode: "machine" });
    assert.ok(!m.includes("--permission-mode") && !m.includes("--setting-sources"), "이 컴퓨터 설정 따르기는 두 옵션을 뺀다");
  });
  test("이어 가기·모델", () => {
    const a = claudeArgs({ ...base, permMode: "ask", resumeId: "abc", model: "haiku" });
    assert.equal(a[a.indexOf("--resume") + 1], "abc"); assert.equal(a[a.indexOf("--model") + 1], "haiku");
  });
  test("도구를 쉬운 말로", () => {
    assert.equal(toolSummary("Write", { file_path: "/a/b/hello.txt" }).summary, "파일 쓰는 중: hello.txt");
    assert.equal(toolSummary("Bash", { command: "ls", description: "목록 보기" }).summary, "명령 실행: 목록 보기");
  });
  test("설명 수준이 글만이면 블록 규칙을 넣지 않는다", () => {
    assert.ok(buildInstructions("", "diagram").includes("dure-flow"));
    assert.ok(!buildInstructions("", "text").includes("dure-flow"));
    assert.ok(buildInstructions("항상 존댓말", "text").includes("항상 존댓말"));
  });
});

describe("세션 (가짜 Claude)", () => {
  const TOKEN = "m2"; let run: Running;
  before(async () => {
    const web = mkdtempSync(join(tmpdir(), "dure-web-")); writeFileSync(join(web, "index.html"), "ok");
    run = await startServer({ port: 0, token: TOKEN, webDir: web, homeDir: home, dataDir: join(root, "data"), pathEnv: bin });
  });
  after(async () => { await run.close(); });

  /** 화면 하나를 흉내 내는 WebSocket. 받은 이벤트를 모아 두고 조건을 기다린다 */
  async function client() {
    const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
    const got: any[] = [];
    ws.on("message", (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok, fail) => { ws.on("open", ok); ws.on("error", fail); });
    const send = (o: unknown) => ws.send(JSON.stringify(o));
    const until = async (pred: (m: any) => boolean, ms = 5000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { const hit = got.find(pred); if (hit) return hit; await new Promise((r) => setTimeout(r, 20)); }
      throw new Error("기다린 메시지가 오지 않았어요: " + pred.toString() + "\n받은 것: " + JSON.stringify(got.slice(-5)));
    };
    const events = (pane: string) => got.filter((m) => m.t === "event" && m.paneId === pane).map((m) => m.e);
    return { ws, got, send, until, events };
  }

  test("창 열기 → 보내기 → 글이 흘러오고 끝난다", async () => {
    const c = await client();
    c.send({ t: "open", paneId: "a1", agent: "claude", folder: "~/에이전트작업/빵집", rules: "항상 존댓말" });
    assert.equal((await c.until((m) => m.t === "opened")).folder, "~/에이전트작업/빵집");
    c.send({ t: "send", paneId: "a1", text: "안녕" });
    await c.until((m) => m.t === "event" && m.paneId === "a1" && m.e.type === "status" && m.e.status === "done");
    const ev = c.events("a1");
    assert.equal(ev.filter((e) => e.type === "text").map((e) => e.delta).join(""), "알겠어요: 안녕");
    assert.ok(ev.some((e) => e.type === "session" && e.id === "11111111-2222-3333-4444-555555555555"));
    assert.ok(ev.some((e) => e.type === "usage" && e.output === 12));
    assert.ok(ev.some((e) => e.type === "you" && e.text === "안녕"), "내가 보낸 말도 기록된다");
    assert.ok(ev.some((e) => e.type === "status" && e.status === "working"));
    const args = JSON.parse(readFileSync(argsFile, "utf8"));
    assert.ok(args.includes("manual") && args.join(" ").includes("항상 존댓말"));
    c.ws.close();
  });

  test("권한: 허용하면 파일이 생기고, 거부하면 안 생긴다", async () => {
    const c = await client();
    mkdirSync(join(home, "허용")); mkdirSync(join(home, "거부"));
    c.send({ t: "open", paneId: "ok1", agent: "claude", folder: "~/허용" });
    c.send({ t: "open", paneId: "no1", agent: "claude", folder: "~/거부" });
    await c.until((m) => m.t === "opened" && m.paneId === "no1");
    c.send({ t: "send", paneId: "ok1", text: "파일 만들어줘" });
    c.send({ t: "send", paneId: "no1", text: "파일 만들어줘" });
    const p1 = await c.until((m) => m.paneId === "ok1" && m.e?.type === "permission");
    const p2 = await c.until((m) => m.paneId === "no1" && m.e?.type === "permission");
    assert.equal(p1.e.tool, "Write");
    assert.ok(c.events("ok1").some((e) => e.type === "status" && e.status === "waiting"));
    assert.ok(c.events("ok1").some((e) => e.type === "tool" && e.summary === "파일 쓰는 중: hello.txt"));
    c.send({ t: "permission", paneId: "ok1", id: p1.e.id, allow: true });
    c.send({ t: "permission", paneId: "no1", id: p2.e.id, allow: false });
    await c.until((m) => m.paneId === "ok1" && m.e?.type === "status" && m.e.status === "done");
    await c.until((m) => m.paneId === "no1" && m.e?.type === "status" && m.e.status === "done");
    assert.ok(existsSync(join(home, "허용", "hello.txt")));
    assert.ok(!existsSync(join(home, "거부", "hello.txt")));
    assert.match(c.events("no1").filter((e) => e.type === "text").map((e) => e.delta).join(""), /거부하셔서/);
    c.ws.close();
  });

  test("화면이 다시 붙으면 지난 이벤트를 받는다", async () => {
    const c = await client();
    c.send({ t: "attach" });
    const snap = await c.until((m) => m.t === "snapshot");
    const a1 = snap.sessions.find((s: any) => s.paneId === "a1");
    assert.ok(a1 && a1.running && a1.sessionId);
    assert.ok(a1.log.some((e: any) => e.type === "text"));
    c.ws.close();
  });

  test("거절: 홈 밖 폴더, 모르는·설치 안 된 에이전트, 없는 창", async () => {
    const c = await client();
    c.send({ t: "open", paneId: "x1", agent: "claude", folder: tmpdir() });   // 있는 폴더, 시험 홈 밖
    assert.match((await c.until((m) => m.t === "error" && m.paneId === "x1")).message, /홈 폴더 밖/);
    c.send({ t: "open", paneId: "x2", agent: "모르는것", folder: "~" });
    assert.match((await c.until((m) => m.t === "error" && m.paneId === "x2")).message, /대화로 연결할 수 없어요/);
    c.send({ t: "open", paneId: "x3", agent: "codex", folder: "~" });   // 이 시험 PATH엔 codex가 없음
    assert.match((await c.until((m) => m.t === "error" && m.paneId === "x3")).message, /찾지 못했어요/);
    c.send({ t: "send", paneId: "없음", text: "hi" });
    await new Promise((r) => setTimeout(r, 100));
    c.send({ t: "send", paneId: "nope", text: "hi" });
    assert.match((await c.until((m) => m.t === "error" && m.paneId === "nope")).message, /열리지 않았어요/);
    c.ws.close();
  });

  test("창을 닫으면 프로세스도 끝난다", async () => {
    const c = await client();
    c.send({ t: "close", paneId: "a1" });
    await new Promise((r) => setTimeout(r, 300));
    c.send({ t: "attach" });
    const snap = await c.until((m) => m.t === "snapshot");
    assert.ok(!snap.sessions.some((s: any) => s.paneId === "a1"));
    c.ws.close();
  });
});
