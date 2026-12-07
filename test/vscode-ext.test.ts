// VS Code 확장: 화면은 CSP 아래서 돈다 → HTML 안 style 속성을 쓰지 않는다. .vsix가 필요한 파일을 다 담는다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..", "vscode-extension");

// .vsix(zip) 안 보기: 맥은 unzip, 윈도우는 기본 tar(bsdtar)
const zipList = (f: string) => (process.platform === "win32" ? execFileSync("tar", ["-tf", f], { encoding: "utf8" }) : execFileSync("unzip", ["-Z1", f], { encoding: "utf8" })).replace(/\r/g, "");
const zipRead = (f: string, name: string) => (process.platform === "win32" ? execFileSync("tar", ["-xOf", f, name], { encoding: "utf8" }) : execFileSync("unzip", ["-p", f, name], { encoding: "utf8" }));

test("패널 화면: 인라인 style·인라인 스크립트 없이, 정해진 메시지만 보낸다", () => {
  const js = readFileSync(join(dir, "media", "panel.js"), "utf8");
  assert.ok(!/style="/.test(js));
  const kinds = [...js.matchAll(/postMessage\(\{ type: "([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(kinds)].sort(), ["file", "new", "permission", "ready", "send", "start"]);
  const ext = readFileSync(join(dir, "extension.js"), "utf8");
  assert.match(ext, /default-src 'none'/);
  assert.match(ext, /script-src 'nonce-/);
});

test(".vsix: 매니페스트와 확장 파일", () => {
  const out = execFileSync(process.execPath, [join(dir, "pack.mjs")], { encoding: "utf8" }).trim();
  const list = zipList(out).split("\n");
  for (const f of ["extension.vsixmanifest", "[Content_Types].xml", "extension/package.json", "extension/extension.js", "extension/media/panel.js", "extension/media/panel.css", "extension/media/activity.png", "extension/LICENSE.txt"]) assert.ok(list.includes(f), f);
});

test("확장 글자: 쓰는 말은 모두 en · ja · zh 사전에 있고, 메뉴 글자(package.nls)도 다 있다", async () => {
  const { createRequire } = await import("node:module");
  const { D, pick, make } = createRequire(import.meta.url)(join(dir, "media", "i18n.js"));
  const used = new Set<string>();
  for (const f of ["extension.js", join("media", "panel.js")]) for (const m of readFileSync(join(dir, f), "utf8").matchAll(/\bt\("((?:[^"\\]|\\.)+)"/g)) used.add(m[1]);
  assert.ok(used.size >= 30, String(used.size));
  for (const l of ["en", "ja", "zh"]) for (const k of used) assert.ok(k in D[l], `${l}: ${k}`);
  assert.equal(pick("ko"), "ko"); assert.equal(pick("ja"), "ja"); assert.equal(pick("zh-tw"), "zh"); assert.equal(pick("de"), "en");
  assert.equal(make("en")("{name}에게 부탁하기", { name: "Codex" }), "Ask Codex");
  assert.equal(make("ko")("바뀐 파일 {n}개", { n: 2 }), "바뀐 파일 2개");
  const keys = [...readFileSync(join(dir, "package.json"), "utf8").matchAll(/"%(\w+)%"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 5);
  for (const f of ["package.nls.json", "package.nls.ko.json", "package.nls.ja.json", "package.nls.zh-cn.json", "package.nls.zh-tw.json"]) {
    const nls = JSON.parse(readFileSync(join(dir, f), "utf8"));
    for (const k of keys) assert.ok(typeof nls[k] === "string" && nls[k], `${f}: ${k}`);
  }
  const out = execFileSync(process.execPath, [join(dir, "pack.mjs")], { encoding: "utf8" }).trim();
  const list = zipList(out).split("\n");
  for (const f of ["extension/media/i18n.js", "extension/package.nls.json", "extension/package.nls.ko.json"]) assert.ok(list.includes(f), f);
  const manifest = zipRead(out, "extension.vsixmanifest");
  assert.ok(!manifest.includes("%description%"), "마켓 설명은 실제 글");
});
