// 접속 보호 시험. 토큰·Host·Origin·경로 탈출·WebSocket
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startServer, type Running } from "../server/main.ts";

const TOKEN = "test-token-abc";
let run: Running;
let web: string;

before(async () => {
  web = mkdtempSync(join(tmpdir(), "dure-web-"));
  writeFileSync(join(web, "index.html"), "<p>화면</p>");
  mkdirSync(join(web, "js"));
  writeFileSync(join(web, "js", "a.js"), "1");
  writeFileSync(join(tmpdir(), "dure-secret.txt"), "비밀");
  run = await startServer({ port: 0, token: TOKEN, webDir: web });
});
after(async () => { await run.close(); });

// fetch는 Host 헤더를 못 바꿔서 http.request로 직접 보낸다
function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: run.port, path, headers: { host: `127.0.0.1:${run.port}`, ...headers } }, (res) => {
      let body = ""; res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", fail); req.end();
  });
}
const cookie = () => ({ cookie: `dure_token=${TOKEN}` });

test("토큰 없이 들어오면 거절", async () => {
  assert.equal((await get("/")).status, 403);
  assert.equal((await get("/api/health")).status, 403);
});

test("틀린 토큰은 거절", async () => {
  assert.equal((await get("/?t=wrong")).status, 403);
});

test("맞는 토큰으로 처음 들어오면 쿠키를 주고 주소에서 토큰을 지운다", async () => {
  const r = await get(`/?t=${TOKEN}`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, "/");
  const sc = String(r.headers["set-cookie"]);
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/);
});

test("쿠키가 있으면 화면과 API가 열린다", async () => {
  const page = await get("/", cookie());
  assert.equal(page.status, 200); assert.match(page.body, /화면/);
  const api = await get("/api/health", cookie());
  assert.equal(api.status, 200); assert.equal(JSON.parse(api.body).ok, true);
});

test("다른 주소 이름(Host)으로 오면 거절 — DNS 리바인딩 막기", async () => {
  assert.equal((await get("/", { ...cookie(), host: `evil.example:${run.port}` })).status, 403);
});

test("다른 사이트(Origin)에서 온 API 요청은 거절", async () => {
  assert.equal((await get("/api/health", { ...cookie(), origin: "https://evil.example" })).status, 403);
  assert.equal((await get("/api/health", { ...cookie(), origin: `http://127.0.0.1:${run.port}` })).status, 200);
});

test("화면 폴더 밖 파일은 못 꺼낸다", async () => {
  for (const p of ["/../dure-secret.txt", "/%2e%2e/dure-secret.txt", "/js/../../dure-secret.txt", "/..%2fdure-secret.txt"]) {
    const r = await get(p, cookie());
    assert.notEqual(r.status, 200, p);
    assert.doesNotMatch(r.body, /비밀/, p);
  }
});

function wsOpen(headers: Record<string, string>): Promise<{ ok: boolean; first?: unknown }> {
  return new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers });
    ws.on("message", (m) => { done({ ok: true, first: JSON.parse(String(m)) }); ws.close(); });
    ws.on("error", () => done({ ok: false }));
    ws.on("unexpected-response", () => done({ ok: false }));
  });
}

test("WebSocket: 쿠키와 우리 Origin이 있어야 열린다", async () => {
  const origin = `http://127.0.0.1:${run.port}`;
  assert.equal((await wsOpen({ origin })).ok, false, "쿠키 없음");
  assert.equal((await wsOpen({ ...cookie() })).ok, false, "Origin 없음");
  assert.equal((await wsOpen({ ...cookie(), origin: "https://evil.example" })).ok, false, "다른 Origin");
  const good = await wsOpen({ ...cookie(), origin });
  assert.equal(good.ok, true);
  assert.deepEqual((good.first as { type: string }).type, "hello");
});
