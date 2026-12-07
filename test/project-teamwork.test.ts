// 묶음: 서버가 역할을 지키고, 다른 창 소식을 붙이고, 같은 폴더는 줄 세우고, 자동으로 넘기고, 상한에서 멈춘다.
// 가짜 Claude(만들기) + 가짜 Codex(검토)로 토큰 없이 시험한다.
import { WIN, fakeNode } from "./helpers/fake.ts";
import { test, after, describe } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startServer, type Running } from "../server/main.ts";
import { cleanGroups, digest, digestLine, parseReview, reviewRequest } from "../server/groups.ts";

describe("묶음 계산", () => {
  test("프로젝트 검사: 없는 창 빼기, 한 창은 한 프로젝트, 한 창 이상, 색은 #rrggbb만", () => {
    const g = cleanGroups([
      { id: "g1", name: "가", way: "split", maker: "x", members: ["a", "b", "zz"], color: "#4A9EED" },
      { id: "g2", way: "weird", members: ["b", "c"], color: "red;background:url(x)" },
      { id: "../", members: ["c", "d"] },
      { id: "g3", members: ["zz"] },
    ], new Set(["a", "b", "c", "d"]));
    assert.equal(g.length, 2);
    assert.deepEqual(g[0], { id: "g1", name: "가", way: "split", maker: "a", members: ["a", "b"], auto: true, color: "#4a9eed" });
    assert.deepEqual(g[1], { id: "g2", name: "프로젝트", way: "split", maker: "c", members: ["c"], auto: true, color: "" }, "대화 하나짜리도 남고, 이상한 색은 버린다");
  });
  test("검토 명세 읽기", () => {
    assert.deepEqual(parseReview('좋아요\n```dure-review\n{"ok": true, "fixes": []}\n```'), { ok: true, fixes: [] });
    assert.deepEqual(parseReview('```dure-review\n{"ok": true, "fixes": ["하나"]}\n```'), { ok: false, fixes: ["하나"] }, "고칠 것이 있으면 ok가 아님");
    assert.equal(parseReview("그냥 글"), null);
    assert.equal(parseReview("```dure-review\n{깨짐\n```"), null);
  });
  test("다른 창 소식은 짧게 (창 600자, 전체 1,500자)", () => {
    const long = "가".repeat(5000);
    const log: any[] = [{ type: "you", text: long }, { type: "message-start" }, { type: "text", delta: long }, { type: "tool", name: "Write", summary: "파일 쓰는 중: a.html", file: "/w/a.html" }];
    const line = digestLine("Codex", "검토 담당", log, 0);
    assert.ok(line.length <= 600 && line.includes("a.html"));
    assert.ok(digest([line, line, line, line]).length <= 1500);
    assert.equal(digestLine("Codex", "검토 담당", log, log.length), "", "새 일이 없으면 빈 줄");
    assert.match(reviewRequest("Claude Code", "메뉴판", ["a.html"], "만들었어요"), /dure-review/);
  });
});

const root = mkdtempSync(join(tmpdir(), "dure-test-"));
const home = join(root, "home"); const bin = join(root, "bin"); const data = join(root, "data"); const rpc = join(root, "codex.rpc");
for (const d of ["w", "t"]) mkdirSync(join(home, d), { recursive: true });
mkdirSync(bin);
const wrap = (name: string, fake: string, env: Record<string, string> = {}) => fakeNode(bin, name, join(import.meta.dirname, "fake-agents", fake), { env });
wrap("claude", "fake-claude.ts"); wrap("codex", "fake-codex.ts", { FAKE_RPC_FILE: rpc });
const TOKEN = "t3";
const rpcs = () => existsSync(rpc) ? readFileSync(rpc, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];

describe("서버 묶음 흐름 (가짜 Claude 만들기 + 가짜 Codex 검토)", () => {
  let run: Running;
  after(async () => { await run?.close(); });
  let c: { got: any[]; send: (o: unknown) => void; until: (f: (m: any) => boolean, ms?: number) => Promise<any>; ws: WebSocket };
  const evs = (pane: string, type?: string) => c.got.filter((m) => m.t === "event" && m.paneId === pane && (!type || m.e.type === type)).map((m) => m.e);
  const lastGroups = () => [...c.got].reverse().find((m) => m.t === "groups");

  test("묶음을 서버로: 검사·저장·알림", async () => {
    run = await startServer({ port: 0, token: TOKEN, webDir: root, homeDir: home, dataDir: data, pathEnv: bin });
    const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
    const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok) => ws.on("open", ok));
    const until = async (f: (m: any) => boolean, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { const h = got.find(f); if (h) return h; await new Promise((r) => setTimeout(r, 20)); } throw new Error("안 옴: " + JSON.stringify(got.slice(-4))); };
    c = { got, send: (o) => ws.send(JSON.stringify(o)), until, ws };
    c.send({ t: "open", paneId: "mk", agent: "claude", folder: "~/w" });
    c.send({ t: "open", paneId: "rv", agent: "codex", folder: "~/w" });
    await until((m) => m.t === "opened" && m.paneId === "rv");
    await until((m) => m.t === "opened" && m.paneId === "mk");
    c.send({ t: "groups", groups: [{ id: "g1", name: "메뉴판", way: "split", maker: "mk", members: ["mk", "rv", "없는창"] }] });
    const g = await until((m) => m.t === "groups" && m.groups.length === 1);
    assert.deepEqual(g.groups[0].members, ["mk", "rv"]);
    if (!WIN) assert.equal(statSync(join(data, "groups.json")).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
  });

  test("대화 이름: 열 때 받고(줄바꿈·앞뒤 공백 정리, 60자), 바꾸면 모두에게 알리고, 다시 붙으면 그대로", async () => {
    c.send({ t: "title", paneId: "mk", title: "  메뉴판\n만들기 " + "가".repeat(80) });
    const o = await c.until((m) => m.t === "opened" && m.paneId === "mk" && m.title);
    assert.equal(o.title, ("메뉴판 만들기 " + "가".repeat(80)).slice(0, 60));
    c.send({ t: "attach" });
    const snap = await c.until((m) => m.t === "snapshot");
    assert.equal(snap.sessions.find((x: any) => x.paneId === "mk").title, o.title);
    assert.equal(snap.sessions.find((x: any) => x.paneId === "rv").title, "");
  });

  test("검토 담당은 읽기 전용으로 다시 실행되고, 고치려는 일은 묻지 않고 거절한다", async () => {
    await c.until((m) => m.paneId === "rv" && m.e?.type === "note" && /이제 Reviewer/.test(m.e.text));
    c.send({ t: "send", paneId: "rv", text: "dist 지워 줘" });
    await c.until((m) => m.paneId === "rv" && m.e?.type === "note" && /Reviewer라 거절/.test(m.e.text));
    await c.until((m) => m.paneId === "rv" && m.e?.status === "done");
    const starts = rpcs().filter((r) => r.method === "thread/start" || r.method === "thread/resume");
    const last = starts.at(-1)!.params;
    assert.equal(last.approvalPolicy, "never"); assert.equal(last.sandbox, "read-only");
    assert.ok(!evs("rv", "permission").length, "화면에 묻지 않음");
    const sent = rpcs().filter((r) => r.method === "turn/start").at(-1)!.params.input[0].text;
    assert.match(sent, /\[역할\] 당신은 검토 담당/);
  });

  test("묶음 전체에 부탁(역할 분담): 만들기 → 자동으로 검토 → 고칠 것 → 다시 만들기 → 상한에서 멈춤", async () => {
    c.send({ t: "group-send", groupId: "g1", text: "흐름 보여줘" });
    await c.until((m) => m.paneId === "mk" && m.e?.type === "you" && m.e.toGroup);
    await c.until((m) => m.paneId === "rv" && m.e?.type === "handoff" && m.e.dir === "in");
    const req = await (async () => { for (let i = 0; i < 200; i++) { const t = rpcs().filter((r) => r.method === "turn/start").map((r) => r.params.input[0].text).find((x) => x.includes("[검토 요청]")); if (t) return t; await new Promise((r) => setTimeout(r, 20)); } return ""; })();
    assert.match(req, /부탁: 흐름 보여줘/); assert.match(req, /Claude Code의 답/);
    // 검토에서 고칠 것 1개 → 만들기 담당에게 넘김 (넘기기 2번째)
    await c.until((m) => m.paneId === "mk" && m.e?.type === "handoff" && m.e.dir === "in");
    // 만들기 담당이 고친 뒤 또 검토로 넘기려 하면 상한(2번) → 멈춤
    const stop = await c.until((m) => m.t === "groups" && m.runs?.g1?.step === "stopped");
    assert.equal(stop.runs.g1.round, 2);
    await c.until((m) => m.paneId === "mk" && m.e?.type === "note" && /상한/.test(m.e.text));
    assert.ok(stop.runs.g1.tokens > 0, "토큰을 셈");
    // 계속하기 → 다시 검토로
    const before = evs("rv", "handoff").filter((e) => e.dir === "in").length;
    c.send({ t: "group-continue", groupId: "g1" });
    await c.until(() => evs("rv", "handoff").filter((e) => e.dir === "in").length > before);
  });

  test("통과하면 멈춘다", async () => {
    await c.until((m) => m.t === "groups" && m.runs?.g1?.step === "stopped" && c.got.filter((x) => x.t === "groups" && x.runs?.g1?.step === "stopped").length >= 2, 8000);
    c.send({ t: "group-send", groupId: "g1", text: "통과할 일 해 줘" });
    await c.until((m) => m.t === "groups" && m.runs?.g1?.step === "passed", 8000);
    await c.until((m) => m.paneId === "mk" && m.e?.type === "note" && /검토 통과/.test(m.e.text));
  });

  test("묶음 안 창에 말하면 다른 창 소식을 짧게 같이 보낸다", async () => {
    c.send({ t: "send", paneId: "mk", text: "하나 더" });
    await c.until((m) => m.paneId === "mk" && m.e?.type === "context");
    const ctx = evs("mk", "context").at(-1);
    assert.match(ctx.text, /묶음 소식/); assert.match(ctx.text, /Codex\(검토 담당\)/);
    assert.ok(ctx.text.length <= 1500);
  });

  test("같이 방식: 같은 폴더는 한 번에 하나, 앞 창이 끝나면 줄 선 말을 보낸다", async () => {
    c.send({ t: "open", paneId: "a1", agent: "claude", folder: "~/t" });
    c.send({ t: "open", paneId: "a2", agent: "claude", folder: "~/t" });
    await c.until((m) => m.t === "opened" && m.paneId === "a2");
    await c.until((m) => m.t === "opened" && m.paneId === "a1");
    c.send({ t: "groups", groups: [...lastGroups().groups, { id: "g2", name: "같이", way: "together", maker: "a1", members: ["a1", "a2"] }] });
    await c.until((m) => m.t === "groups" && m.groups.length === 2);
    c.send({ t: "send", paneId: "a1", text: "흐름 보여줘" });
    await c.until((m) => m.paneId === "a1" && m.e?.status === "working");
    c.send({ t: "send", paneId: "a2", text: "안녕" });
    await c.until((m) => m.paneId === "a2" && m.e?.type === "note" && /차례 기다리는 중/.test(m.e.text));
    const a1done = c.got.findIndex((m) => m.paneId === "a1" && m.e?.status === "done");
    await c.until((m) => m.paneId === "a2" && m.e?.status === "done");
    const a2work = c.got.findIndex((m) => m.paneId === "a2" && m.e?.status === "working");
    const a1doneNow = c.got.findIndex((m) => m.paneId === "a1" && m.e?.status === "done");
    assert.ok(a2work > (a1done >= 0 ? a1done : a1doneNow), "a1이 끝난 뒤에 a2가 일함");
  });

  test("폴더 모으기: 다른 폴더에서 새 대화로", async () => {
    c.send({ t: "move", paneId: "a2", folder: "~/w" });
    const o = await c.until((m) => m.t === "opened" && m.paneId === "a2" && m.folder.endsWith("/w"));
    assert.ok(o);
    await c.until((m) => m.paneId === "a2" && m.e?.type === "note" && /옮겼어요/.test(m.e.text));
  });

  test("창을 닫으면 프로젝트에서 빠지고, 하나만 남아도 프로젝트는 남는다 (같이 일하기는 꺼짐)", async () => {
    c.send({ t: "close", paneId: "mk" });
    const m = await c.until((m) => m.t === "groups" && m.groups.some((g: any) => g.id === "g1" && g.members.length === 1));
    assert.ok(!Object.keys(m.runs).includes("g1"), "주고받기 상태는 지운다");
    c.ws.close();
  });
});

describe("서버를 껐다 켜도 주고받기 상태가 남는다", () => {
  test("상한에서 멈춘 묶음은 다시 켠 뒤 '계속하기'로 이어 간다", async () => {
    const data2 = join(root, "data2");
    const open = async (run: Running) => {
      const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
      const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
      await new Promise((ok) => ws.on("open", ok));
      const until = async (f: (m: any) => boolean, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const h = got.find(f); if (h) return h; await new Promise((r) => setTimeout(r, 20)); } throw new Error("안 옴"); };
      return { ws, got, until, send: (o: unknown) => ws.send(JSON.stringify(o)) };
    };
    let run = await startServer({ port: 0, token: TOKEN, webDir: root, homeDir: home, dataDir: data2, pathEnv: bin });
    let c = await open(run);
    c.send({ t: "open", paneId: "m2", agent: "claude", folder: "~/w" });
    c.send({ t: "open", paneId: "r2", agent: "codex", folder: "~/w" });
    await c.until((m) => m.t === "opened" && m.paneId === "r2"); await c.until((m) => m.t === "opened" && m.paneId === "m2");
    c.send({ t: "groups", groups: [{ id: "g9", name: "다시", way: "split", maker: "m2", members: ["m2", "r2"] }] });
    await c.until((m) => m.t === "groups" && m.groups.length === 1);
    c.send({ t: "group-send", groupId: "g9", text: "흐름 보여줘" });
    await c.until((m) => m.t === "groups" && m.runs?.g9?.step === "stopped");
    await new Promise((r) => setTimeout(r, 100));
    c.ws.close(); await run.close();
    if (!WIN) assert.equal(statSync(join(data2, "runs.json")).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
    run = await startServer({ port: 0, token: TOKEN, webDir: root, homeDir: home, dataDir: data2, pathEnv: bin });
    c = await open(run);
    c.send({ t: "attach" });
    const g = await c.until((m) => m.t === "groups");
    assert.equal(g.runs.g9.step, "stopped");
    c.send({ t: "group-continue", groupId: "g9" });
    await c.until((m) => m.paneId === "r2" && m.e?.type === "handoff" && m.e.dir === "in");
    c.ws.close(); await run.close();
  });
});
