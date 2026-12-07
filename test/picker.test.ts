// 폴더 창(Finder 고르기) 시험: 진짜 osascript 대신 가짜를 PATH에 둔다. 진짜 홈은 건드리지 않는다
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FolderError, pickFolder } from "../server/folders.ts";
import { WIN } from "./helpers/fake.ts";
const MAC_ONLY = { skip: WIN ? "맥 폴더 창(osascript) 시험" : false };

const root = mkdtempSync(join(tmpdir(), "dure-pick-"));
const home = join(root, "home"), bin = join(root, "bin"), outside = join(root, "outside"), argsLog = join(root, "args.txt");
mkdirSync(join(home, "에이전트작업", "가계부"), { recursive: true }); mkdirSync(bin); mkdirSync(outside);
/** 가짜 osascript: 받은 인자를 적어 두고, 정해 둔 대로 답한다 */
function fake(body: string) {
  writeFileSync(join(bin, "osascript"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsLog}"\n${body}\n`);
  chmodSync(join(bin, "osascript"), 0o755);
}
const PATH = `${bin}:/usr/bin:/bin`;

test("고른 폴더를 ~/ 경로로 돌려준다. 시작 위치는 셸이 아닌 인자로만 넘긴다", MAC_ONLY, async () => {
  fake(`echo "${join(home, "에이전트작업", "가계부")}/"`);
  assert.equal(await pickFolder(join(home, "에이전트작업"), home, PATH, "darwin"), "~/에이전트작업/가계부");
  const args = readFileSync(argsLog, "utf8").trim().split("\n");
  assert.ok(args.at(-1)!.endsWith("/에이전트작업"));
  assert.ok(args.some((a) => a.includes("choose folder")));
});

test("취소하면 null", MAC_ONLY, async () => {
  fake(`echo "execution error: User canceled. (-128)" >&2; exit 1`);
  assert.equal(await pickFolder(home, home, PATH, "darwin"), null);
});

test("홈 밖을 고르면 거절", MAC_ONLY, async () => {
  fake(`echo "${outside}"`);
  await assert.rejects(pickFolder(home, home, PATH, "darwin"), (e: FolderError) => e.status === 403);
});

test("창이 열려 있는 동안 또 부르면 거절", MAC_ONLY, async () => {
  fake(`sleep 1; echo "${home}"`);
  const first = pickFolder(home, home, PATH, "darwin");
  await assert.rejects(pickFolder(home, home, PATH, "darwin"), (e: FolderError) => e.status === 409);
  assert.equal(await first, "~");
});

test("맥·윈도우가 아니면 안내", async () => {
  await assert.rejects(pickFolder(home, home, PATH, "linux"), (e: FolderError) => e.status === 501);
});
