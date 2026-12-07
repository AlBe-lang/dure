// 편집기로 열기: 진짜 편집기는 띄우지 않는다. 가짜 code를 PATH에 두고, 실행은 가로챈다
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { FolderError } from "../server/folders.ts";
import { WIN } from "./helpers/fake.ts";
import { findEditors, openIn, resolveTarget } from "../server/editors.ts";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "dure-ed-")));
const MAC_ONLY = { skip: WIN ? "맥 앱 폴더(.app) · open -a 시험" : false };
const home = join(root, "home"), bin = join(root, "bin"), apps = join(root, "Applications"), outside = join(root, "outside");
const proj = join(home, "에이전트작업", "빵집");
mkdirSync(join(proj, "src", "pages"), { recursive: true }); mkdirSync(bin); mkdirSync(outside);
mkdirSync(join(apps, "Grok Build.app"), { recursive: true });   // 이름이 바뀐 Cursor도 찾는다
writeFileSync(join(proj, "index.html"), "<p>hi</p>");
writeFileSync(join(proj, "src", "pages", "menu.json"), "{}");
writeFileSync(join(outside, "secret.txt"), "x");
writeFileSync(join(bin, "code"), "#!/bin/sh\nexit 0\n"); chmodSync(join(bin, "code"), 0o755);
const PATH = `${bin}:/usr/bin:/bin`;

test("PATH의 code와 앱 폴더의 Cursor를 찾는다 (VS Code 먼저)", MAC_ONLY, async () => {
  const eds = await findEditors(PATH, [apps]);
  assert.deepEqual(eds.map((e) => [e.id, !!e.cli, !!e.app]), [["vscode", true, false], ["cursor", false, true]]);
  assert.deepEqual(await findEditors("/usr/bin:/bin", []), []);
});

test("폴더, 폴더 안 파일, 하위 폴더의 같은 이름 파일을 연다", async () => {
  assert.equal(await resolveTarget("~/에이전트작업/빵집", undefined, home), proj);
  assert.equal(await resolveTarget(proj, "index.html", home), join(proj, "index.html"));
  assert.equal(await resolveTarget(proj, "menu.json", home), join(proj, "src", "pages", "menu.json"));
  assert.equal(await resolveTarget(proj, "src/pages/menu.json", home), join(proj, "src", "pages", "menu.json"));
});

test("홈 밖, 폴더 밖, 없는 파일, 이상한 이름은 거절", async () => {
  await assert.rejects(resolveTarget(outside, undefined, home), (e: FolderError) => e.status === 403);
  await assert.rejects(resolveTarget(proj, "../../../outside/secret.txt", home), (e: FolderError) => e.status === 400);
  await assert.rejects(resolveTarget(proj, join(outside, "secret.txt"), home), (e: FolderError) => e.status === 400);
  await assert.rejects(resolveTarget(proj, "없는.txt", home), (e: FolderError) => e.status === 404);
  await assert.rejects(resolveTarget(proj, "a\nb", home), (e: FolderError) => e.status === 400);
  await assert.rejects(resolveTarget(123, undefined, home), (e: FolderError) => e.status === 400);
});

test("명령이 있으면 명령으로, 앱만 있으면 open -a로 연다 (셸 없이, 절대 경로만)", MAC_ONLY, async () => {
  const calls: [string, string[]][] = [];
  const run = async (cmd: string, args: string[]) => { calls.push([cmd, args]); };
  const [vs, cur] = await findEditors(PATH, [apps]);
  await openIn(vs, proj, PATH, run);
  await openIn(cur, join(proj, "index.html"), PATH, run);
  assert.deepEqual(calls, [[join(bin, "code"), [proj]], ["open", ["-a", join(apps, "Grok Build.app"), join(proj, "index.html")]]]);
  await assert.rejects(openIn(vs, "-install-extension", PATH, run), (e: FolderError) => e.status === 400);
});

test("API: 찾은 편집기 목록(경로는 안 보냄)과 열기, 다른 사이트 요청은 거절", MAC_ONLY, async () => {
  const { startServer } = await import("../server/main.ts");
  const calls: [string, string[]][] = [];
  const run = await startServer({ port: 0, token: "t-ed", webDir: join(import.meta.dirname, "..", "web"), homeDir: home, dataDir: join(root, "data"), pathEnv: PATH,
    editorAppDirs: [apps], launchEditor: async (cmd, args) => { calls.push([cmd, args]); } });
  const base = `http://127.0.0.1:${run.port}`;
  const h = { cookie: "dure_token=t-ed", origin: base, "content-type": "application/json" };
  try {
    const list = await (await fetch(`${base}/api/editors`, { headers: h })).json();
    assert.deepEqual(list, { editors: [{ id: "vscode", name: "VS Code" }, { id: "cursor", name: "Cursor" }] });
    const r = await fetch(`${base}/api/editors/open`, { method: "POST", headers: h, body: JSON.stringify({ editor: "cursor", folder: "~/에이전트작업/빵집", file: "menu.json" }) });
    assert.equal(r.status, 200);
    assert.deepEqual(calls, [["open", ["-a", join(apps, "Grok Build.app"), join(proj, "src", "pages", "menu.json")]]]);
    const bad = await fetch(`${base}/api/editors/open`, { method: "POST", headers: h, body: JSON.stringify({ folder: outside }) });
    assert.equal(bad.status, 403);
    const cross = await fetch(`${base}/api/editors/open`, { method: "POST", headers: { ...h, origin: "https://evil.example" }, body: JSON.stringify({ folder: proj }) });
    assert.equal(cross.status, 403);
    assert.equal(calls.length, 1);
  } finally { await run.close(); }
});
