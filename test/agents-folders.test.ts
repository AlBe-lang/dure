// 에이전트 찾기, 작업 폴더 보기·만들기, 직접 추가한 에이전트 저장
// 실제 에이전트는 실행하지 않는다. 임시 홈 폴더와 가짜 실행 파일로만 시험한다.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, parseVersion, which } from "../server/agents/discover.ts";
import { WIN, exe, fakeEcho, tempRoot } from "./helpers/fake.ts";
import { cleanName, createFolder, FolderError, listDirs } from "../server/folders.ts";
import { startServer, type Running } from "../server/main.ts";

const root = tempRoot("dure-test-");
const home = join(root, "home");
const bin = join(root, "bin");
const outside = join(root, "outside");
mkdirSync(home); mkdirSync(bin); mkdirSync(outside);

const fakeCli = (name: string, versionLine: string) => fakeEcho(bin, name, versionLine);
fakeCli("claude", "2.1.329 (Claude Code)");
fakeCli("gemini", "0.66.0");
fakeCli("qwen", "qwen-code v1.4.2");
writeFileSync(join(bin, "codex"), "not executable");   // 실행 권한 없음 → 없는 것으로

describe("에이전트 찾기", () => {
  test("버전 글자에서 숫자만 뽑는다", () => {
    assert.equal(parseVersion("2.1.329 (Claude Code)"), "2.1.329");
    assert.equal(parseVersion("codex-cli 0.163.0"), "0.163.0");
    assert.equal(parseVersion("no version"), null);
  });
  test("PATH에서 실행 파일을 찾고, 실행 권한이 없으면 없는 것으로 본다", async () => {
    assert.equal(await which("claude", bin), join(bin, exe("claude")));
    assert.equal(await which("codex", bin), null);
    assert.equal(await which("kimi", bin), null);
  });
  test("찾은 것은 버전까지 읽는다", async () => {
    const f = await discover(["claude", "gemini", "kimi"], bin);
    assert.deepEqual(f.get("claude"), { installed: true, path: join(bin, exe("claude")), version: "2.1.329" });
    assert.equal(f.get("gemini")!.version, "0.66.0");
    assert.equal(f.get("kimi")!.installed, false);
  });
});

describe("작업 폴더", () => {
  before(() => {
    mkdirSync(join(home, "에이전트작업", "빵집"), { recursive: true });
    mkdirSync(join(home, ".숨김"));
    mkdirSync(join(home, "Documents"));
    symlinkSync(outside, join(home, "밖으로"), "junction");   // 홈 밖을 가리키는 바로가기
  });

  test("홈 안 폴더를 보여주고, 숨김 폴더는 빼고, 위 폴더를 알려준다", async () => {
    const l = await listDirs("~", home);
    assert.equal(l.path, "~");
    assert.equal(l.parent, null);
    const names = l.dirs.map((d) => d.name);
    assert.ok(names.includes("Documents") && names.includes("에이전트작업"));
    assert.ok(!names.includes(".숨김"));
    const sub = await listDirs("~/에이전트작업", home);
    assert.equal(sub.parent, "~");
    assert.deepEqual(sub.dirs.map((d) => d.path), ["~/에이전트작업/빵집"]);
  });

  test("홈 밖은 막는다: 바로 경로, ../, 바로가기", async () => {
    for (const p of [outside, "~/../outside", "~/밖으로", "/etc"]) {
      await assert.rejects(listDirs(p, home), (e: unknown) => e instanceof FolderError && [403, 404].includes(e.status), p);
    }
  });

  test("새 폴더 이름 검사", () => {
    assert.equal(cleanName("  엄마 생일 초대장 "), "엄마-생일-초대장");
    for (const bad of ["", "   ", "../x", "a/b", "a\\b", ".env", "x:y", "a".repeat(81), 3]) {
      assert.throws(() => cleanName(bad), FolderError, String(bad));
    }
  });

  test("작업 폴더 뿌리 안에 만들고, 있는 이름이면 알려준다", async () => {
    const r = join(home, "새뿌리");                     // 뿌리가 없어도 함께 만든다
    assert.equal(await createFolder(r, "모임 안내", home), "~/새뿌리/모임-안내");
    assert.ok(statSync(join(r, "모임-안내")).isDirectory());
    await assert.rejects(createFolder(r, "모임 안내", home), (e: unknown) => e instanceof FolderError && e.status === 409);
  });

  test("뿌리가 홈 밖이면 만들지 않는다", async () => {
    await assert.rejects(createFolder(outside, "x", home), (e: unknown) => e instanceof FolderError && e.status === 403);
    assert.ok(!existsSync(join(outside, "x")));
  });
});

describe("API", () => {
  const TOKEN = "m1-token";
  let run: Running;
  const dataDir = join(root, "data");
  before(async () => {
    const web = mkdtempSync(join(tmpdir(), "dure-web-"));
    writeFileSync(join(web, "index.html"), "ok");
    mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ lang: "ko" }));   // 컴퓨터 언어와 상관없이 "에이전트작업"
    run = await startServer({ port: 0, token: TOKEN, webDir: web, homeDir: home, dataDir, pathEnv: bin });
  });
  after(async () => { await run.close(); });

  function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; json: any }> {
    return new Promise((ok, fail) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ host: "127.0.0.1", port: run.port, path, method, headers: {
        host: `127.0.0.1:${run.port}`, cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}`,
        ...(data ? { "content-type": "application/json" } : {}), ...extra } }, (res) => {
        let s = ""; res.setEncoding("utf8"); res.on("data", (c) => (s += c));
        res.on("end", () => { let j = null; try { j = JSON.parse(s); } catch {} ok({ status: res.statusCode ?? 0, json: j }); });
      });
      req.on("error", fail); if (data) req.write(data); req.end();
    });
  }

  test("에이전트 목록: 설치된 것은 버전과 함께", async () => {
    const r = await call("GET", "/api/agents");
    assert.equal(r.status, 200);
    const by = Object.fromEntries(r.json.agents.map((a: any) => [a.id, a]));
    assert.equal(by.claude.installed, true); assert.equal(by.claude.version, "2.1.329");
    assert.equal(by.codex.installed, false);
    assert.equal(by.kimi.installed, false);
  });

  test("직접 추가: 명령 이름만 받고, 저장되고, 설치 여부를 바로 확인한다", async () => {
    for (const bad of [{ name: "x", cmd: "../evil" }, { name: "x", cmd: "rm -rf" }, { name: "x", cmd: "/bin/sh" }, { name: "", cmd: "qwen" }]) {
      assert.equal((await call("POST", "/api/agents", bad)).status, 400, JSON.stringify(bad));
    }
    const r = await call("POST", "/api/agents", { name: "Qwen Code", cmd: "qwen", link: "ACP", color: "#336699" });
    assert.equal(r.status, 201);
    assert.equal(r.json.agent.installed, true);
    assert.equal(r.json.agent.version, "1.4.2");
    assert.equal((await call("POST", "/api/agents", { name: "또", cmd: "qwen" })).status, 409);
    assert.equal((await call("POST", "/api/agents", { name: "Claude 둘", cmd: "claude" })).status, 409);
    const saved = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    assert.equal(saved.customAgents[0].cmd, "qwen");
    if (!WIN) assert.equal(statSync(join(dataDir, "config.json")).mode & 0o777, 0o600);   // 윈도우는 이 권한 방식이 없다 (사용자 폴더 권한을 따름)
    const d = await call("DELETE", `/api/agents/${r.json.agent.id}`);
    assert.equal(d.status, 200);
    assert.ok(!d.json.agents.some((a: any) => a.cmd === "qwen"));
    assert.equal((await call("DELETE", "/api/agents/claude")).status, 404);   // 알려진 에이전트는 못 뺀다
  });

  test("폴더: 보기와 만들기", async () => {
    const l = await call("GET", "/api/folders");
    assert.equal(l.status, 200);
    assert.equal(l.json.workRoot, "~/에이전트작업");
    assert.deepEqual(l.json.dirs.map((d: any) => d.name), ["빵집"]);
    const c = await call("POST", "/api/folders", { name: "가계부 정리" });
    assert.equal(c.status, 201); assert.equal(c.json.path, "~/에이전트작업/가계부-정리");
    assert.equal((await call("POST", "/api/folders", { name: "../밖" })).status, 400);
    assert.equal((await call("GET", "/api/folders?path=" + encodeURIComponent(outside))).status, 403);
  });

  test("바꾸는 요청은 우리 화면에서 온 것만: Origin 없음·다른 Origin·JSON 아님은 거절", async () => {
    const noOrigin = await call("POST", "/api/folders", { name: "a" }, { origin: "" });
    assert.equal(noOrigin.status, 403);
    assert.equal((await call("POST", "/api/folders", { name: "a" }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await call("POST", "/api/folders", undefined, { "content-type": "text/plain" })).status, 415);
    assert.ok(!existsSync(join(home, "에이전트작업", "a")));
  });
});

test("화면에 보이는 폴더 주소는 늘 / (윈도우 \\ 도)", async () => {
  const { display } = await import("../server/folders.ts");
  const { sep } = await import("node:path");
  assert.equal(display(["H", "a", "b"].join(sep), "H"), "~/a/b");
});
