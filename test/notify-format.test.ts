// 메신저별 알림 모양: 내용은 같고 모양만 다르다. 진짜 메신저로는 보내지 않는다 (모양만 만든다).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Gather, discordBody, kakaoTemplate, mergeNotes, noteFor, plainText, slackBody, telegramBody, took, type Note } from "../server/notify.ts";
import { lastSaid } from "../server/sessions.ts";
import { setServerLang } from "../server/i18n.ts";

setServerLang("ko");
const URL = "https://my-mac.tail-test.ts.net/#pane=p1";
const wait = noteFor("waiting", { title: "사진 <정리>", agent: "Claude Code", folder: "/Users/me/빵집", waiting: 2, url: URL });

test("확인 필요: 제목 · 한 줄 · 항목 (폴더는 이름만)", () => {
  assert.equal(wait.title, "확인이 필요해요");
  assert.equal(wait.line, "Claude Code가 내 확인을 기다려요.");
  assert.deepEqual(wait.items, [["대화", "사진 <정리>"], ["폴더", "빵집"], ["기다리는 확인", "2개"], ["에이전트", "Claude Code"]]);
  const err = noteFor("error", { title: "x", agent: "Codex", folder: "C:\\work\\장부", summary: "비밀" });
  assert.equal(err.items[1][1], "장부", "윈도우 경로도 이름만");
  assert.equal(err.summary, undefined, "문제 알림에는 요약을 붙이지 않음");
  assert.equal(took(20_000), "1분 안"); assert.equal(took(12 * 60_000), "12분"); assert.equal(took(65 * 60_000), "1시간 5분");
});

test("슬랙: Block Kit (header · section · fields · 단추 · context), 꺾쇠는 바꿔 씀", () => {
  const b = slackBody(wait) as any;
  assert.deepEqual(b.blocks.map((x: any) => x.type), ["header", "section", "section", "actions", "context"]);
  assert.equal(b.blocks[0].text.text, "🟠 확인이 필요해요");
  assert.equal(b.blocks[2].fields[0].text, "*대화*\n사진 &lt;정리&gt;", "<링크|글> 같은 슬랙 문법이 끼어들지 않게");
  assert.equal(b.blocks[3].elements[0].url, URL);
  assert.ok(!slackBody({ ...wait, url: undefined }).blocks.some((x: any) => x.type === "actions"), "주소가 없으면 단추 없음");
});

test("디스코드: Embed 색 막대 · fields · 아무도 부르지 않음", () => {
  const b = discordBody({ ...wait, items: [["대화", "@everyone 봐"]] }) as any;
  assert.deepEqual(b.allowed_mentions, { parse: [] });
  assert.equal(b.embeds[0].color, 0xfdba7f);
  assert.equal(b.embeds[0].url, URL);
  assert.match(b.embeds[0].description, /\[두레에서 열기 →\]\(https:/);
  assert.equal(discordBody(noteFor("done", { title: "a", agent: "b", folder: "c" })).embeds[0].color, 0x3ba55d);
});

test("텔레그램: HTML (꺾쇠 바꿔 씀) + 주소 단추, 허용 · 거부 단추는 없음", () => {
  const b = telegramBody(wait) as any;
  assert.equal(b.parse_mode, "HTML");
  assert.match(b.text, /<b>대화<\/b> 사진 &lt;정리&gt;/);
  assert.deepEqual(b.reply_markup.inline_keyboard, [[{ text: "두레에서 열기", url: URL }]]);
  assert.ok(!("callback_data" in b.reply_markup.inline_keyboard[0][0]));
  assert.equal("reply_markup" in telegramBody({ ...wait, url: undefined }), false);
});

test("카카오톡: 글 200자 + 단추는 주소가 있을 때만", () => {
  const long: Note = { ...wait, items: [["대화", "가".repeat(400)]] };
  const k = kakaoTemplate(long) as any;
  assert.equal(k.text.length, 200); assert.equal(k.button_title, "두레에서 열기"); assert.equal(k.link.web_url, URL);
  assert.equal("button_title" in kakaoTemplate({ ...wait, url: undefined }), false);
  assert.match(plainText(wait), /^\[두레\] 확인이 필요해요\nClaude Code가 내 확인을 기다려요\.\n\n대화: /);
});

test("요약은 켰을 때만, 에이전트의 마지막 말 첫 줄 80자", () => {
  const log: any[] = [{ type: "you", text: "정리해 줘" }, { type: "message-start" }, { type: "text", delta: "처음 말" },
    { type: "message-start" }, { type: "text", delta: "\n  사진 248장을 " }, { type: "text", delta: "나눴어요.\n둘째 줄" }, { type: "status", status: "done" }];
  assert.equal(lastSaid(log), "사진 248장을 나눴어요.");
  assert.equal(lastSaid([{ type: "you", text: "x" }] as any), undefined);
  assert.equal(lastSaid([{ type: "message-start" }, { type: "text", delta: "가".repeat(100) }] as any)!.length, 80);
  const d = noteFor("done", { title: "a", agent: "b", folder: "c", summary: "사진을 나눴어요." });
  assert.match(telegramBody(d).text, /<i>요약: 사진을 나눴어요\.<\/i>/);
});

test("1분 안에 같은 종류는 모아서 한 번 (처음 것은 바로)", async () => {
  let now = 0; const out: Note[] = [];
  const g = new Gather((n) => out.push(n), 50, () => now);
  const done = (title: string, folder: string) => noteFor("done", { title, agent: "Codex", folder, url: URL });
  g.push(done("사진", "빵집")); assert.equal(out.length, 1);
  now = 10; g.push(done("메뉴", "빵집")); g.push(done("주문", "장부"));
  g.push(noteFor("error", { title: "x", agent: "Codex", folder: "y" }));
  assert.equal(out.length, 2, "다른 종류는 따로 바로");
  await new Promise((r) => setTimeout(r, 80)); now = 60;
  assert.equal(out.length, 3);
  assert.equal(out[2].title, "대화 2개가 일을 끝냈어요");
  assert.deepEqual(out[2].items, [["대화", "메뉴 · 주문"], ["폴더", "빵집 · 장부"]]);
  assert.equal(out[2].url, "https://my-mac.tail-test.ts.net/", "모은 알림은 대화 하나가 아니라 두레 첫 화면으로");
  assert.equal(mergeNotes([wait, wait]).title, "확인이 필요한 대화가 2개예요");
  g.close();
});
