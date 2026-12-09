// 시작 도우미: 실제로 설치하거나 창을 띄우지 않는다. 실행은 가로채고, 설치가 끝난 것처럼 가짜 파일만 만든다
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { startServer } from "../server/main.ts";
import { loginScript, withSetupDirs, type Opener, type Runner } from "../server/setup.ts";
import { exe, pathWith, tempRoot, WIN } from "./helpers/fake.ts";

const root = tempRoot("dure-setup-");
const home = join(root, "home"), bin = join(root, "bin");
mkdirSync(home); mkdirSync(bin);
const put = (name: string) => { const p = join(bin, exe(name)); writeFileSync(p, WIN ? "@exit /b 0\r\n" : "#!/bin/sh\nexit 0\n"); chmodSync(p, 0o755); };

test("Claude Code 공식 설치 위치와 두레의 Node 폴더도 찾아본다 (이미 있으면 그대로)", () => {
  assert.equal(withSetupDirs("/usr/bin:/bin", "/h", "darwin", "/n/bin"), "/usr/bin:/bin:/h/.local/bin:/n/bin");
  assert.equal(withSetupDirs("/h/.local/bin:/usr/bin", "/h", "darwin", "/h/.local/bin"), "/h/.local/bin:/usr/bin");
  assert.equal(withSetupDirs("C:\\w", "C:\\u", "win32", "C:\\n").split(";").length, 3);
});

test("정해 둔 공식 명령만 실행 → 끝나면 로그인 창 → 로그인되면 준비됨", async () => {
  const runs: [string, string[]][] = [], opens: [string, string[]][] = [];
  let loggedIn = false, finish: (() => void) | null = null;
  const run: Runner = async (b, args) => {
    runs.push([b, args]);
    if (args.includes("status")) return { code: loggedIn ? 0 : 1, out: "secret@example.com" };
    await new Promise<void>((r) => { finish = r; });   // 설치는 시험이 끝내 줄 때까지 기다린다
    put("claude");
    return { code: 0, out: "ok" };
  };
  const open: Opener = async (b, args) => { opens.push([b, args]); };
  const TOKEN = "t".repeat(32);
  const srv = await startServer({ port: 0, token: TOKEN, webDir: join(import.meta.dirname, "..", "web"), homeDir: home, dataDir: join(home, ".dure"), pathEnv: pathWith(bin), setupRun: run, setupOpen: open, phonePort: 0, tailscale: null });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", Host: `127.0.0.1:${srv.port}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json() as any };
  };
  try {
    const items = (await call("GET", "/api/setup")).json.items;
    assert.deepEqual(items.map((i: any) => [i.id, i.installed]), [["claude", false], ["codex", false], ["antigravity", false]]);
    assert.equal(items[0].installCmd, WIN ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash");
    assert.equal(items[1].installCmd, "npm install -g @openai/codex");
    assert.equal(items[2].installCmd, null); assert.equal(items[2].page, "https://antigravity.google/");

    // 목록에 없는 것, 설치 명령이 없는 것, 명령을 보내도 무시
    assert.equal((await call("POST", "/api/setup/install", { id: "rm -rf ~" })).status, 404);
    assert.equal((await call("POST", "/api/setup/install", { id: "antigravity" })).status, 400);
    assert.equal((await call("POST", "/api/setup/login", { id: "claude" })).status, 409, "설치 전엔 로그인 창 없음");

    assert.equal((await call("POST", "/api/setup/install", { id: "claude", cmd: "echo hi", args: ["x"] })).status, 200);
    assert.equal((await call("POST", "/api/setup/install", { id: "claude" })).status, 200, "두 번 눌러도 한 번만");
    assert.equal(runs.filter(([, a]) => !a.includes("status")).length, 1);
    assert.deepEqual(runs[0], WIN ? ["powershell.exe", ["-NoProfile", "-Command", "irm https://claude.ai/install.ps1 | iex"]] : ["/bin/bash", ["-c", "curl -fsSL https://claude.ai/install.sh | bash"]]);
    assert.equal((await call("GET", "/api/setup")).json.items[0].job.state, "running");

    finish!(); await new Promise((r) => setTimeout(r, 50));
    const after = (await call("GET", "/api/setup")).json.items[0];
    assert.deepEqual([after.installed, after.loggedIn, after.job.state], [true, false, "done"]);
    assert.ok(!JSON.stringify(after).includes("secret@"), "로그인 확인 출력(계정)은 넘기지 않음");

    assert.equal((await call("POST", "/api/setup/login", { id: "claude" })).status, 200);
    assert.deepEqual(opens, [[join(bin, exe("claude")), ["auth", "login"]]]);
    assert.equal((await call("POST", "/api/setup/login", { id: "antigravity" })).status, 400);

    loggedIn = true;
    assert.equal((await call("GET", "/api/setup")).json.items[0].loggedIn, true);
    const agents = (await call("GET", "/api/agents")).json.agents;
    assert.equal(agents.find((a: any) => a.id === "claude").installed, true, "설치한 뒤 에이전트 목록에도 바로 보임");
  } finally { await srv.close(); }
});

test("맥 로그인 창 스크립트: 이상한 글자가 든 경로도 그대로 넘기고, 스스로 지운다", { skip: WIN ? "맥 전용" : false }, () => {
  const dir = join(root, "login 'x' $(y)"); mkdirSync(dir);
  const tools = join(root, "tools $(z)"); mkdirSync(tools);
  const echo = join(tools, "say it"); writeFileSync(echo, '#!/bin/sh\nprintf "%s|" "$@" > "$OUT"\n'); chmodSync(echo, 0o755);
  const f = join(dir, "login.command"); writeFileSync(f, loginScript(dir, echo, ["auth", "a b;rm"]), { mode: 0o700 });
  const out = join(root, "args.txt");
  execFileSync("/bin/sh", [f], { env: { PATH: "/usr/bin:/bin", OUT: out } });
  assert.equal(readFileSync(out, "utf8"), "auth|a b;rm|");
  assert.equal(existsSync(dir), false);
});
