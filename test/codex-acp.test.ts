// Codex(app-server)·ACP(agy acp) 어댑터. 가짜 CLI로 토큰 없이 서버 전체 흐름을 시험한다.
import { fakeNode, pathWith } from "./helpers/fake.ts";
import { test, after, describe } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startServer, type Running } from "../server/main.ts";
import { CODEX_PERM, mcpOffConfig, unwrapShell } from "../server/adapters/codex.ts";
import { toClassify } from "../server/adapters/acp.ts";

const root = mkdtempSync(join(tmpdir(), "dure-test-"));
const home = join(root, "home"); const bin = join(root, "bin"); const data = join(root, "data");
const rpcCodex = join(root, "codex.rpc"); const rpcAcp = join(root, "acp.rpc"); const argsAcp = join(root, "acp.args");
mkdirSync(join(home, "작업", "cx"), { recursive: true }); mkdirSync(join(home, "작업", "ag"), { recursive: true }); mkdirSync(bin);
fakeNode(bin, "codex", join(import.meta.dirname, "fake-agents", "fake-codex.ts"), { env: { FAKE_RPC_FILE: rpcCodex } });
fakeNode(bin, "agy", join(import.meta.dirname, "fake-agents", "fake-acp.ts"), { env: { FAKE_RPC_FILE: rpcAcp }, argsFile: argsAcp });
const PATHENV = pathWith(bin);
const TOKEN = "n2";
const rpcs = (f: string) => existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];

async function connect(run: Running) {
  const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
  const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
  await new Promise((ok) => ws.on("open", ok));
  const until = async (f: (m: any) => boolean, ms = 5000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const hit = got.find(f); if (hit) return hit; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error("기다리던 소식이 오지 않았어요: " + JSON.stringify(got.slice(-3)));
  };
  return { ws, got, until, send: (o: unknown) => ws.send(JSON.stringify(o)) };
}
const start = () => startServer({ port: 0, token: TOKEN, webDir: root, homeDir: home, dataDir: data, pathEnv: PATHENV });

describe("Codex 어댑터 부품", () => {
  test("셸 감싸기 벗기기", () => {
    assert.equal(unwrapShell(`/bin/zsh -lc "printf '안녕' > hello.txt"`), "printf '안녕' > hello.txt");
    assert.equal(unwrapShell("/bin/bash -c 'ls -la'"), "ls -la");
    assert.equal(unwrapShell("ls"), "ls");
  });
  test("권한 방식 대응 (S2 확인: 매번 묻기 = on-request + read-only)", () => {
    assert.deepEqual(CODEX_PERM.ask, { approvalPolicy: "on-request", sandbox: "read-only" });
    assert.equal(CODEX_PERM.plan?.approvalPolicy, "never");
    assert.equal(CODEX_PERM.machine, null);
    for (const k of ["ask", "edits", "auto", "plan"] as const) assert.notEqual(CODEX_PERM[k]?.sandbox, "danger-full-access");
  });
  test("MCP 끄기 설정", () => {
    assert.deepEqual(mcpOffConfig(["a", "b"]), { mcp_servers: { a: { enabled: false }, b: { enabled: false } }, features: { apps: false, plugins: false } });
  });
});

describe("ACP 도구 → 분류기 모양", () => {
  test("S2 agy 모양", () => {
    assert.deepEqual(toClassify({ kind: "edit", locations: [{ path: "/w/hello.txt" }], rawInput: { Path: "/w/hello.txt" } }), { tool: "Write", input: { file_path: "/w/hello.txt" } });
    assert.equal(toClassify({ kind: "execute", rawInput: { CommandLine: "ls -la" } }).input.command, "ls -la");
    assert.match(String(toClassify({ kind: "delete", locations: [{ path: "/w/a" }] }).input.command), /^rm /);
  });
});

describe("서버 + 가짜 Codex·ACP", () => {
  let run: Running | null = null;
  after(async () => { await run?.close(); });

  test("Codex: MCP 끄기·기본 모델·지시를 넣어 열고, 권한 허용으로 파일을 만든다", async () => {
    run = await start();
    const c = await connect(run!);
    c.send({ t: "open", paneId: "cx1", agent: "codex", folder: "~/작업/cx", perm: "ask", rules: "존댓말로", visual: "diagram" });
    await c.until((m) => m.t === "opened");
    c.send({ t: "send", paneId: "cx1", text: "파일 만들어 줘" });
    const ask = await c.until((m) => m.paneId === "cx1" && m.e?.type === "permission");
    const ts = rpcs(rpcCodex).find((r) => r.method === "thread/start").params;
    assert.equal(ts.approvalPolicy, "on-request"); assert.equal(ts.sandbox, "read-only");
    assert.deepEqual(ts.config.mcp_servers, { notion: { enabled: false }, figma: { enabled: false } });
    assert.equal(ts.model, "fake-luna", "고르지 않으면 Codex 기본 모델");
    assert.match(ts.developerInstructions, /존댓말로/); assert.match(ts.developerInstructions, /dure-flow/);
    assert.equal(ask.e.tool, "Bash"); assert.equal(ask.e.cmd, "printf '안녕' > hello.txt");
    assert.equal(ask.e.level, "caution");
    c.send({ t: "permission", paneId: "cx1", id: ask.e.id, allow: true });
    await c.until((m) => m.paneId === "cx1" && m.e?.type === "status" && m.e.status === "done");
    assert.ok(existsSync(join(home, "작업", "cx", "hello.txt")));
    assert.ok(c.got.some((m) => m.paneId === "cx1" && m.e?.type === "text" && /만들었어요/.test(m.e.delta)) || c.got.filter((m) => m.e?.type === "text").map((m) => m.e.delta).join("").includes("만들었어요"));
    const usage = c.got.find((m) => m.paneId === "cx1" && m.e?.type === "usage").e;
    assert.deepEqual([usage.input, usage.cacheRead, usage.output], [200, 1000, 30]);
    c.ws.close();
  });

  test("Codex: 지우기는 위험으로 분류하고 항상 허용을 막는다, 거부하면 실행하지 않는다", async () => {
    const c = await connect(run!);
    c.send({ t: "send", paneId: "cx1", text: "dist 지워 줘" });
    const ask = await c.until((m) => m.paneId === "cx1" && m.e?.type === "permission" && /rm/.test(m.e.cmd));
    assert.equal(ask.e.level, "danger"); assert.equal(ask.e.canAlways, false);
    c.send({ t: "permission", paneId: "cx1", id: ask.e.id, allow: false });
    await c.until((m) => m.paneId === "cx1" && m.e?.type === "text" && /거부/.test(m.e.delta) || c.got.filter((x) => x.paneId === "cx1" && x.e?.type === "text").map((x) => x.e.delta).join("").includes("거부하셔서"));
    c.ws.close();
  });

  test("ACP(agy): 실행 인자·권한 모드, 첫 말에만 지시, 파일 권한 허용", async () => {
    const c = await connect(run!);
    c.send({ t: "open", paneId: "ag1", agent: "antigravity", folder: "~/작업/ag", perm: "edits", rules: "존댓말로", visual: "diagram" });
    await c.until((m) => m.t === "opened" && m.paneId === "ag1");
    c.send({ t: "send", paneId: "ag1", text: "파일 만들어 줘" });
    const ask = await c.until((m) => m.paneId === "ag1" && m.e?.type === "permission");
    assert.match(readFileSync(argsAcp, "utf8"), /^acp --disable-telemetry/);
    const calls = rpcs(rpcAcp);
    assert.equal(calls.find((r) => r.method === "session/set_mode").params.modeId, "accept-edits");
    assert.deepEqual(calls.find((r) => r.method === "initialize").params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
    assert.match(calls.find((r) => r.method === "session/prompt").params.prompt[0].text, /존댓말로[\s\S]*파일 만들어 줘/);
    assert.equal(ask.e.tool, "Write");
    c.send({ t: "permission", paneId: "ag1", id: ask.e.id, allow: true });
    await c.until((m) => m.paneId === "ag1" && m.e?.status === "done");
    assert.ok(existsSync(join(home, "작업", "ag", "hello.txt")));
    c.send({ t: "send", paneId: "ag1", text: "계획 세워서 해 줘" });
    await c.until((m) => m.paneId === "ag1" && m.e?.status === "done" && c.got.filter((x) => x.paneId === "ag1" && x.e?.status === "done").length >= 2);
    const prompts = rpcs(rpcAcp).filter((r) => r.method === "session/prompt");
    assert.ok(!/존댓말로/.test(prompts[1].params.prompt[0].text), "지시는 첫 말에만");
    const flows = c.got.filter((m) => m.paneId === "ag1" && m.e?.type === "text" && m.e.delta.includes("dure-flow"));
    assert.equal(flows.length, 1, "계획은 한 번만 흐름도로");
    assert.match(flows[0].e.delta, /"s":"done"[\s\S]*"s":"done"/, "마지막 상태로");
    c.ws.close();
  });

  test("다시 켜면 Codex는 thread/resume, ACP는 session/load (지난 대화를 다시 그리지 않음)", async () => {
    await run!.close(); run = null;
    rmSync(rpcCodex, { force: true }); rmSync(rpcAcp, { force: true });
    run = await start();
    const c = await connect(run!);
    c.send({ t: "send", paneId: "cx1", text: "이어서" });
    c.send({ t: "send", paneId: "ag1", text: "이어서" });
    await c.until((m) => m.paneId === "cx1" && m.e?.status === "done");
    await c.until((m) => m.paneId === "ag1" && m.e?.status === "done");
    assert.equal(rpcs(rpcCodex).find((r) => r.method === "thread/resume").params.threadId, "019a0000-0000-7000-8000-000000000001");
    assert.equal(rpcs(rpcAcp).find((r) => r.method === "session/load").params.sessionId, "aaaaaaaa-1111-2222-3333-444444444444");
    assert.ok(!c.got.some((m) => m.e?.type === "text" && m.e.delta.includes("예전 답")), "load 때 다시 온 대화는 버린다");
    c.ws.close();
  });
});
