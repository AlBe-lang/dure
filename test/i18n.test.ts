// 서버 말 번역: 한국어가 기본이자 열쇠, 사전에 없으면 한국어 그대로.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addServerDict, setServerLang, t } from "../server/i18n.ts";
import { noteFor } from "../server/notify.ts";

test("기본은 한국어, 자리 채우기", () => {
  setServerLang("ko");
  assert.equal(t("없는 API예요."), "없는 API예요.");
  assert.equal(t("{port}번 포트를 이미 다른 프로그램이 쓰고 있어요.", { port: 8795 }), "8795번 포트를 이미 다른 프로그램이 쓰고 있어요.");
  assert.equal(noteFor("done", { title: "", agent: "Codex", folder: "/Users/me/빵집" }).line, "Codex가 일을 끝냈어요.");
});

test("사전에 없으면 한국어로 돌아온다", () => {
  setServerLang("en");
  assert.equal(t("사전에 없는 말이에요 {n}", { n: 3 }), "사전에 없는 말이에요 3");
  setServerLang("ko");
});

test("모르는 언어는 한국어", () => {
  setServerLang("xx");
  addServerDict("en", { "시험용 말": "test words" });
  assert.equal(t("시험용 말"), "시험용 말");
  setServerLang(undefined);
  assert.equal(t("시험용 말"), "시험용 말");
});

test("사전에 있는 말은 번역한다 (자리·조사 포함)", () => {
  addServerDict("ja", { "시험용 말": "テスト" });
  addServerDict("en", { "{agent}{ga} 일을 끝냈어요.": "{agent} finished." });
  setServerLang("en");
  assert.equal(t("시험용 말"), "test words");
  assert.equal(t("시험용 말", undefined, "ja"), "テスト");
  assert.equal(t("시험용 말", undefined, "ko"), "시험용 말");
  assert.equal(noteFor("done", { title: "", agent: "Codex", folder: "/Users/me/bakery" }).line, "Codex finished.");
  setServerLang("ko");
});

test("열쇠 목록: 겹치지 않는 문자열 배열", () => {
  const keys = JSON.parse(readFileSync(join(import.meta.dirname, "..", "server", "i18n", "keys-server.json"), "utf8"));
  assert.ok(Array.isArray(keys) && keys.length > 0 && keys.every((k: unknown) => typeof k === "string"));
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.includes("{agent}{ga} 일을 끝냈어요."));
});
