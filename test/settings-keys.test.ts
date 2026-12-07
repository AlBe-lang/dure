// 설정 서버 저장, API 키(키체인), 로그인 방식에 따른 환경 변수.
// 진짜 키체인은 건드리지 않는다: PATH 맨 앞에 가짜 `security`를 둬서 임시 파일에 저장한다.
import { fakeNode, pathWith, WIN } from "./helpers/fake.ts";
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import WebSocket from "ws";
import { startServer, type Running } from "../server/main.ts";
import { getSecret, hasSecret, setSecret, deleteSecret } from "../server/secrets.ts";
import { defaultDataDir, OLD_SERVICE } from "../server/migrate.ts";

const root = mkdtempSync(join(tmpdir(), "dure-test-"));
const home = join(root, "home"); const bin = join(root, "bin"); const data = join(root, "data");
const vault = join(root, "vault.json"); const envFile = join(root, "env.json");
mkdirSync(join(home, "작업"), { recursive: true }); mkdirSync(bin);

// 가짜 security: add/find/delete-generic-password 를 vault.json 에 흉내 낸다
writeFileSync(join(bin, "security"), `#!${process.execPath}
const fs = require("fs"); const f = ${JSON.stringify(vault)};
const v = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
const a = process.argv.slice(2); const get = (k) => a[a.indexOf(k) + 1];
const key = get("-s") + "/" + get("-a");
if (a[0] === "add-generic-password") { v[key] = get("-w"); fs.writeFileSync(f, JSON.stringify(v)); process.exit(0); }
if (a[0] === "find-generic-password") { if (!(key in v)) process.exit(44); if (a.includes("-w")) console.log(v[key]); process.exit(0); }
if (a[0] === "delete-generic-password") { delete v[key]; fs.writeFileSync(f, JSON.stringify(v)); process.exit(0); }
process.exit(1);
`);
chmodSync(join(bin, "security"), 0o755);
const fake = join(import.meta.dirname, "fake-agents", "fake-claude.ts");
fakeNode(bin, "claude", fake, { env: { FAKE_ENV_FILE: envFile } });
const PATHENV = pathWith(bin);
if (WIN) process.env.DURE_SECRETS_DIR = join(root, "secrets");   // 윈도우는 진짜 DPAPI로 임시 폴더에만 저장

describe("키체인 (가짜 security)", () => {
  test("저장·있는지·꺼내기·지우기", async () => {
    assert.equal(await hasSecret("apikey:claude", PATHENV), false);
    await setSecret("apikey:claude", "sk-test-123", PATHENV);
    assert.equal(await hasSecret("apikey:claude", PATHENV), true);
    assert.equal(await getSecret("apikey:claude", PATHENV), "sk-test-123");
    await setSecret("apikey:claude", "sk-test-456", PATHENV);   // 덮어쓰기
    assert.equal(await getSecret("apikey:claude", PATHENV), "sk-test-456");
    await deleteSecret("apikey:claude", PATHENV);
    assert.equal(await getSecret("apikey:claude", PATHENV), null);
  });
  test("예전 이름으로 저장된 키는 처음 꺼낼 때 새 이름으로 옮긴다", { skip: WIN }, async () => {
    const put = (k: string, val: string) => { const v = existsSync(vault) ? JSON.parse(readFileSync(vault, "utf8")) : {}; v[k] = val; writeFileSync(vault, JSON.stringify(v)); };
    const keys = () => Object.keys(JSON.parse(readFileSync(vault, "utf8")));
    put(`${OLD_SERVICE}/apikey:codex`, "sk-old-1");
    assert.equal(await hasSecret("apikey:codex", PATHENV), true);
    assert.ok(keys().includes("dure/apikey:codex") && !keys().includes(`${OLD_SERVICE}/apikey:codex`));
    assert.equal(await getSecret("apikey:codex", PATHENV), "sk-old-1");
    put(`${OLD_SERVICE}/apikey:gemini`, "sk-old-2");
    await deleteSecret("apikey:gemini", PATHENV);                 // 지우면 예전 것도 지워서 되살아나지 않는다
    assert.equal(await getSecret("apikey:gemini", PATHENV), null);
    await deleteSecret("apikey:codex", PATHENV);
  });
  test("이름·값 검사", async () => {
    await assert.rejects(setSecret("../etc", "x", PATHENV));
    await assert.rejects(setSecret("apikey:claude", "", PATHENV));
    await assert.rejects(setSecret("apikey:claude", "a\nb", PATHENV));
  });
});

describe("API와 세션", () => {
  const TOKEN = "m4"; let run: Running;
  before(async () => {
    const web = mkdtempSync(join(tmpdir(), "dure-web-")); writeFileSync(join(web, "index.html"), "ok");
    process.env.ANTHROPIC_API_KEY = "sk-from-shell";   // 셸에 남아 있는 키 (구독일 때 지워져야 함)
    run = await startServer({ port: 0, token: TOKEN, webDir: web, homeDir: home, dataDir: data, pathEnv: PATHENV });
  });
  after(async () => { delete process.env.ANTHROPIC_API_KEY; await run.close(); });

  const call = (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => new Promise((ok, fail) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port: run.port, path, method, headers: { host: `127.0.0.1:${run.port}`, cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}`, ...(data ? { "content-type": "application/json" } : {}) } }, (res) => {
      let s = ""; res.setEncoding("utf8"); res.on("data", (c) => (s += c)); res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(s || "null") }));
    });
    req.on("error", fail); if (data) req.write(data); req.end();
  });

  test("화면 설정: 저장되고, 비밀처럼 보이는 칸은 빼고 저장한다", async () => {
    assert.deepEqual((await call("GET", "/api/settings")).json.settings, {});
    assert.equal((await call("PUT", "/api/settings", { settings: { theme: "dark", agentPerm: { claude: "edits" }, apiKey: "sk-x", token: "t" } })).status, 200);
    const s = (await call("GET", "/api/settings")).json.settings;
    assert.equal(s.theme, "dark"); assert.equal(s.agentPerm.claude, "edits");
    assert.ok(!("apiKey" in s) && !("token" in s));
    if (!WIN) assert.equal(statSync(join(data, "settings.json")).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
  });

  test("API 키: 저장해도 값은 돌려주지 않고, 있는지만 알려준다", async () => {
    assert.equal((await call("GET", "/api/secrets?names=apikey:claude")).json.have["apikey:claude"], false);
    assert.equal((await call("PUT", "/api/secrets/apikey:claude", { value: "sk-real-789" })).status, 200);
    const r = await call("GET", "/api/secrets?names=apikey:claude");
    assert.equal(r.json.have["apikey:claude"], true);
    assert.ok(!JSON.stringify(r.json).includes("sk-real-789"));
    assert.equal((await call("PUT", "/api/secrets/../x", { value: "a" })).status, 404);
    assert.ok(!readFileSync(join(data, "settings.json"), "utf8").includes("sk-real"), "설정 파일에 키가 없다");
  });

  async function openAndAsk(paneId: string, auth: "sub" | "api") {
    const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
    const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok) => ws.on("open", ok));
    ws.send(JSON.stringify({ t: "open", paneId, agent: "claude", folder: "~/작업", auth }));
    const t0 = Date.now();
    while (Date.now() - t0 < 4000 && !got.some((m) => m.t === "opened" || m.t === "error")) await new Promise((r) => setTimeout(r, 20));
    const res = got.find((m) => m.t === "opened" || m.t === "error");
    if (res?.t === "opened") {
      ws.send(JSON.stringify({ t: "send", paneId, text: "안녕" }));
      while (Date.now() - t0 < 4000 && !got.some((m) => m.e?.status === "done")) await new Promise((r) => setTimeout(r, 20));
    }
    ws.close();
    return res;
  }

  test("API 키 로그인: 키체인의 키가 Claude에 넘어간다", async () => {
    const r = await openAndAsk("k1", "api");
    assert.equal(r.t, "opened");
    assert.equal(JSON.parse(readFileSync(envFile, "utf8")).ANTHROPIC_API_KEY, "sk-real-789");
  });

  test("구독 로그인: 셸에 남은 키를 지우고 실행한다", async () => {
    const r = await openAndAsk("k2", "sub");
    assert.equal(r.t, "opened");
    assert.equal(JSON.parse(readFileSync(envFile, "utf8")).ANTHROPIC_API_KEY, null);
  });

  test("API 키 로그인인데 키가 없으면 창을 열지 않고 알려준다", async () => {
    await call("DELETE", "/api/secrets/apikey:claude");
    const r = await openAndAsk("k3", "api");
    assert.equal(r.t, "error"); assert.match(r.message, /API 키가 없어요/);
    if (!WIN) assert.ok(existsSync(vault));   // 맥: 가짜 키체인을 거쳤다
  });
});

test("예전 데이터 폴더는 ~/.dure로 옮기고, 저장된 대화의 화면 부품 이름도 바꾼다", () => {
  const h = mkdtempSync(join(tmpdir(), "dure-mig-"));
  const old = join(h, `.${OLD_SERVICE}`);
  mkdirSync(join(old, "sessions"), { recursive: true });
  writeFileSync(join(old, "settings.json"), "{}");
  writeFileSync(join(old, "sessions", "a.json"), JSON.stringify({ text: "```" + OLD_SERVICE + "-flow\n{}\n```" }));
  assert.equal(defaultDataDir(h), join(h, ".dure"));
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(join(h, ".dure", "settings.json")));
  assert.match(readFileSync(join(h, ".dure", "sessions", "a.json"), "utf8"), /```dure-flow/);
  // 이미 ~/.dure가 있으면 건드리지 않는다
  mkdirSync(old); assert.equal(defaultDataDir(h), join(h, ".dure")); assert.ok(existsSync(old));
});
