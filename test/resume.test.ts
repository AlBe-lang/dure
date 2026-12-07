// 서버를 껐다 켜도 창과 대화가 남고, 말을 보내면 지난 대화(--resume)에 이어 간다.
import { WIN, fakeNode, pathWith } from "./helpers/fake.ts";
import { test, after, describe } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startServer, type Running } from "../server/main.ts";
import { compactLog } from "../server/sessions.ts";

const root = mkdtempSync(join(tmpdir(), "dure-test-"));
const home = join(root, "home"); const bin = join(root, "bin"); const data = join(root, "data");
const argsFile = join(root, "args.json");
mkdirSync(join(home, "작업"), { recursive: true }); mkdirSync(bin);
const fake = join(import.meta.dirname, "fake-agents", "fake-claude.ts");
fakeNode(bin, "claude", fake, { env: { FAKE_ARGS_FILE: argsFile } });
const PATHENV = pathWith(bin);
const TOKEN = "m5";

const start = () => startServer({ port: 0, token: TOKEN, webDir: root, homeDir: home, dataDir: data, pathEnv: PATHENV });
async function connect(run: Running) {
  const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
  const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
  await new Promise((ok) => ws.on("open", ok));
  const until = async (f: (m: any) => boolean, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const hit = got.find(f); if (hit) return hit; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error("기다리던 소식이 오지 않았어요");
  };
  return { ws, got, until, send: (o: unknown) => ws.send(JSON.stringify(o)) };
}

describe("서버를 껐다 켜도 이어 가기", () => {
  let run: Running | null = null;
  after(async () => { await run?.close(); });

  test("저장 → 다시 켜면 쉬는 중으로 돌아오고, 못 한 질문은 취소, 말을 보내면 --resume", async () => {
    run = await start();
    let c = await connect(run);
    c.send({ t: "open", paneId: "r1", agent: "claude", folder: "~/작업" });
    await c.until((m) => m.t === "opened");
    c.send({ t: "send", paneId: "r1", text: "안녕" });
    await c.until((m) => m.e?.status === "done");
    c.send({ t: "send", paneId: "r1", text: "파일 만들어 줘" });
    const ask = await c.until((m) => m.e?.type === "permission");
    c.ws.close();
    await run.close(); run = null;   // 질문에 답하지 않은 채 서버를 끈다

    const f = join(data, "sessions", "r1.json");
    assert.ok(existsSync(f), "창 기록이 저장된다");
    if (!WIN) assert.equal(statSync(f).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
    assert.equal(JSON.parse(readFileSync(f, "utf8")).sessionId, "11111111-2222-3333-4444-555555555555");

    run = await start();
    c = await connect(run);
    c.send({ t: "attach" });
    const snap = await c.until((m) => m.t === "snapshot");
    const s = snap.sessions.find((x: any) => x.paneId === "r1");
    assert.ok(s, "창이 되살아난다");
    assert.equal(s.running, false, "쉬는 중");
    assert.ok(s.log.some((e: any) => e.type === "you" && e.text === "안녕"), "지난 대화가 남아 있다");
    assert.ok(s.log.some((e: any) => e.type === "text" && e.delta.includes("알겠어요: 안녕")), "흘러온 글이 하나로 합쳐져 있다");
    assert.ok(s.log.some((e: any) => e.type === "permission-done" && e.id === ask.e.id && e.expired), "못 한 질문은 취소됨");

    // 취소된 질문에 답해도 아무 일도 없다
    c.send({ t: "permission", paneId: "r1", id: ask.e.id, allow: true });
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(!existsSync(join(home, "작업", "hello.txt")));

    c.send({ t: "send", paneId: "r1", text: "이어서 해 줘" });
    await c.until((m) => m.e?.status === "done");
    const args: string[] = JSON.parse(readFileSync(argsFile, "utf8"));
    assert.equal(args[args.indexOf("--resume") + 1], "11111111-2222-3333-4444-555555555555", "지난 대화에 이어서 실행");

    c.send({ t: "close", paneId: "r1" });
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!existsSync(f), "창을 닫으면 기록도 지운다");
    c.ws.close();
  });

  test("깨진 기록 파일은 건너뛰고 서버는 켜진다", async () => {
    await run?.close(); run = null;
    mkdirSync(join(data, "sessions"), { recursive: true });
    writeFileSync(join(data, "sessions", "bad.json"), "{깨짐");
    writeFileSync(join(data, "sessions", "x.json"), JSON.stringify({ paneId: "다른이름", agent: "claude", cwd: "/", log: [] }));
    run = await start();
    const c = await connect(run);
    c.send({ t: "attach" });
    const snap = await c.until((m) => m.t === "snapshot");
    assert.deepEqual(snap.sessions, []);
    c.ws.close();
  });

  test("글 조각 합치기", () => {
    const out = compactLog([{ type: "message-start" }, { type: "text", delta: "가" }, { type: "text", delta: "나" }, { type: "tool", name: "Write", summary: "s" }, { type: "text", delta: "다" }]);
    assert.deepEqual(out, [{ type: "message-start" }, { type: "text", delta: "가나" }, { type: "tool", name: "Write", summary: "s" }, { type: "text", delta: "다" }]);
  });
});
