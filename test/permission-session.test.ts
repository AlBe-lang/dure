// 세션에서 권한 분류와 "이 폴더에서 항상 허용". 가짜 Claude로 시험한다.
import { fakeNode } from "./helpers/fake.ts";
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import WebSocket from "ws";
import { startServer, type Running } from "../server/main.ts";

const root = mkdtempSync(join(tmpdir(), "dure-test-"));
const home = join(root, "home"); const bin = join(root, "bin"); const data = join(root, "data");
mkdirSync(join(home, "빵집"), { recursive: true }); mkdirSync(join(home, "다른"), { recursive: true }); mkdirSync(bin);
const fake = join(import.meta.dirname, "fake-agents", "fake-claude.ts");
fakeNode(bin, "claude", fake);

describe("권한 분류와 항상 허용", () => {
  const TOKEN = "m3"; let run: Running;
  before(async () => {
    const web = mkdtempSync(join(tmpdir(), "dure-web-")); writeFileSync(join(web, "index.html"), "ok");
    run = await startServer({ port: 0, token: TOKEN, webDir: web, homeDir: home, dataDir: data, pathEnv: bin });
  });
  after(async () => { await run.close(); });

  async function client() {
    const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
    const got: any[] = [];
    ws.on("message", (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok, fail) => { ws.on("open", ok); ws.on("error", fail); });
    const send = (o: unknown) => ws.send(JSON.stringify(o));
    const until = async (pred: (m: any) => boolean, ms = 5000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) { const i = got.findIndex(pred); if (i >= 0) return got.splice(i, 1)[0]; await new Promise((r) => setTimeout(r, 20)); }
      throw new Error("기다린 메시지가 오지 않았어요\n" + JSON.stringify(got.slice(-6)));
    };
    return { ws, got, send, until };
  }
  const api = (method: string, path: string): Promise<any> => new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: run.port, path, method, headers: { host: `127.0.0.1:${run.port}`, cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } }, (res) => {
      let s = ""; res.setEncoding("utf8"); res.on("data", (c) => (s += c)); res.on("end", () => ok({ status: res.statusCode, json: JSON.parse(s || "null") }));
    });
    req.on("error", fail); req.end();
  });

  test("권한 질문에 분류·쉬운 말이 붙어 온다", async () => {
    const c = await client();
    c.send({ t: "open", paneId: "p1", agent: "claude", folder: "~/빵집" });
    await c.until((m) => m.t === "opened");
    c.send({ t: "send", paneId: "p1", text: "설치해줘" });
    const p = (await c.until((m) => m.e?.type === "permission")).e;
    await c.until((m) => m.e?.type === "status" && m.e.status === "waiting");
    assert.equal(p.level, "caution");
    assert.equal(p.title, "필요한 부품을 설치해도 될까요?");
    assert.equal(p.cmd, "npm install");
    assert.equal(p.canAlways, true);
    // 항상 허용
    c.send({ t: "permission", paneId: "p1", id: p.id, allow: true, always: true });
    await c.until((m) => m.e?.type === "status" && m.e.status === "done");
    const rules = JSON.parse(readFileSync(join(data, "allow.json"), "utf8"));
    assert.equal(rules.length, 1); assert.equal(rules[0].key, "Bash:npm install"); assert.equal(rules[0].label, '"npm install" 명령 실행');
    // 같은 폴더에서 다시: 묻지 않고 자동 허용
    c.got.length = 0;
    c.send({ t: "send", paneId: "p1", text: "설치 또 해줘" });
    const auto = (await c.until((m) => m.e?.type === "auto-allowed")).e;
    assert.equal(auto.rule, '"npm install" 명령 실행');
    await c.until((m) => m.e?.type === "status" && m.e.status === "done");
    assert.ok(!c.got.some((m) => m.e?.type === "permission"), "다시 묻지 않는다");
    assert.ok(!c.got.some((m) => m.e?.type === "status" && m.e.status === "waiting"), "기다림 상태도 보내지 않는다");
    c.ws.close();
  });

  test("다른 폴더에서는 다시 묻는다", async () => {
    const c = await client();
    c.send({ t: "open", paneId: "p2", agent: "claude", folder: "~/다른" });
    await c.until((m) => m.t === "opened");
    c.send({ t: "send", paneId: "p2", text: "설치해줘" });
    const p = (await c.until((m) => m.e?.type === "permission")).e;
    c.send({ t: "permission", paneId: "p2", id: p.id, allow: false });
    await c.until((m) => m.e?.type === "status" && m.e.status === "done");
    c.ws.close();
  });

  test("위험한 일은 항상 허용을 보내도 기억하지 않는다", async () => {
    const c = await client();
    c.send({ t: "open", paneId: "p3", agent: "claude", folder: "~/빵집" });
    await c.until((m) => m.t === "opened");
    c.send({ t: "send", paneId: "p3", text: "dist 지워줘" });
    const p = (await c.until((m) => m.e?.type === "permission")).e;
    assert.equal(p.level, "danger"); assert.equal(p.canAlways, false);
    assert.equal(p.title, "파일을 지워도 될까요?");
    c.send({ t: "permission", paneId: "p3", id: p.id, allow: true, always: true });   // 화면이 억지로 보내도
    await c.until((m) => m.e?.type === "status" && m.e.status === "done");
    const rules = JSON.parse(readFileSync(join(data, "allow.json"), "utf8"));
    assert.ok(!rules.some((r: any) => r.key.startsWith("Bash:rm")), "rm은 기억하지 않는다");
    c.send({ t: "send", paneId: "p3", text: "또 지워줘" });
    assert.equal((await c.until((m) => m.e?.type === "permission")).e.level, "danger", "다시 묻는다");
    c.ws.close();
  });

  test("설정에서 보기·지우기 (API)", async () => {
    const l = await api("GET", "/api/allow");
    assert.equal(l.status, 200); assert.equal(l.json.rules.length, 1);
    assert.equal(l.json.rules[0].folder, "~/빵집");
    assert.equal((await api("DELETE", `/api/allow/${l.json.rules[0].id}`)).status, 200);
    assert.equal((await api("GET", "/api/allow")).json.rules.length, 0);
    assert.equal((await api("DELETE", "/api/allow/000000000000")).status, 404);
    assert.ok(existsSync(join(data, "allow.json")));
  });
});
