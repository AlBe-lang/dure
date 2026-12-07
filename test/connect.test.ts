// VS Code 확장 같은 브라우저 밖 화면의 접속: 접속 파일(600) · Bearer 표 · WebSocket 하위 프로토콜
import { SYS_PATH, WIN } from "./helpers/fake.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { startServer } from "../server/main.ts";
import { rootNameFor } from "../server/store.ts";

const root = mkdtempSync(join(tmpdir(), "dure-conn-"));
const home = join(root, "home"), dataDir = join(root, "data"), web = join(root, "web");
mkdirSync(join(home, "에이전트작업"), { recursive: true }); mkdirSync(web); writeFileSync(join(web, "index.html"), "ok");
mkdirSync(dataDir); writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ lang: "ko" }));
const TOKEN = "conn-token_abc-123";

const wsOpen = (url: string, protocols?: string[], headers?: Record<string, string>) => new Promise<{ ok: boolean; first?: any; proto?: string }>((done) => {
  const ws = new WebSocket(url, protocols, { headers });
  ws.once("message", (m) => { done({ ok: true, first: JSON.parse(String(m)), proto: ws.protocol }); ws.close(); });
  ws.once("error", () => done({ ok: false }));
  ws.once("unexpected-response", () => done({ ok: false }));
});

test("접속 파일 · Bearer · WebSocket 표", async () => {
  const run = await startServer({ port: 0, token: TOKEN, webDir: web, homeDir: home, dataDir, pathEnv: SYS_PATH });
  const base = `http://127.0.0.1:${run.port}`;
  try {
    // 접속 파일: 나만 읽을 수 있게(600), 포트와 표
    const file = join(dataDir, "connect.json");
    for (let i = 0; i < 50 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));
    if (!WIN) assert.equal(statSync(file).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
    assert.deepEqual((({ port, token }) => ({ port, token }))(JSON.parse(readFileSync(file, "utf8"))), { port: run.port, token: TOKEN });

    const auth = { authorization: `Bearer ${TOKEN}` };
    assert.equal((await fetch(`${base}/api/config`, { headers: auth })).status, 200);
    assert.equal((await fetch(`${base}/api/config`, { headers: { authorization: "Bearer nope" } })).status, 403);
    assert.equal((await fetch(`${base}/api/config`)).status, 403);
    // 바꾸는 요청: 표가 있으면 Origin 없이도 받고, 다른 사이트 Origin은 표가 있어도 거절
    const post = (h: Record<string, string>) => fetch(`${base}/api/folders`, { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify({ name: "확장" }) });
    assert.equal((await post(auth)).status, 201);
    assert.equal((await post({ ...auth, origin: "https://evil.example" })).status, 403);
    assert.equal((await post({ authorization: "Bearer nope" })).status, 403);

    // WebSocket: 하위 프로토콜에 표. 서버는 "dure"만 돌려준다 (표를 되돌려 보내지 않음)
    const ws = `ws://127.0.0.1:${run.port}/ws`;
    const good = await wsOpen(ws, ["dure", `dure.bearer.${TOKEN}`]);
    assert.equal(good.ok, true); assert.equal(good.first.type, "hello"); assert.equal(good.proto, "dure");
    assert.equal((await wsOpen(ws, ["dure", "dure.bearer.nope"])).ok, false);
    assert.equal((await wsOpen(ws)).ok, false);                                                   // 표도 쿠키도 없음
    assert.equal((await wsOpen(ws, ["dure", `dure.bearer.${TOKEN}`], { origin: "https://evil.example" })).ok, false);
    assert.equal((await wsOpen(ws, undefined, { origin: base, cookie: `dure_token=${TOKEN}` })).ok, true);   // 브라우저 화면은 그대로
  } finally { await run.close(); }
  assert.equal(existsSync(join(dataDir, "connect.json")), false);   // 끄면 지운다
});

test("기본 작업 폴더 이름: 한국어면 에이전트작업, 아니면 Dure", () => {
  assert.equal(rootNameFor("ko"), "에이전트작업");
  assert.equal(rootNameFor("en"), "Dure");
  assert.equal(rootNameFor("", "ko-KR"), "에이전트작업");
  assert.equal(rootNameFor("", "ja-JP"), "Dure");
  assert.equal(rootNameFor(undefined, "en-US"), "Dure");
});
