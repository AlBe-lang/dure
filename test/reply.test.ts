// 텔레그램 답장으로 이어서 하기. 진짜 키체인·진짜 텔레그램은 건드리지 않는다:
// 가짜 `security`(임시 파일)와 가짜 텔레그램(요청을 기록하고, 넣어 둔 새 메시지를 돌려줌)으로 시험한다.
import { fakeNode, pathWith, WIN } from "./helpers/fake.ts";
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import WebSocket from "ws";
import { startServer, type Running } from "../server/main.ts";

const root = mkdtempSync(join(tmpdir(), "dure-reply-"));
const home = join(root, "home"); const bin = join(root, "bin"); const data = join(root, "data"); const vault = join(root, "vault.json");
mkdirSync(join(home, "빵집"), { recursive: true }); mkdirSync(bin);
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
fakeNode(bin, "claude", join(import.meta.dirname, "fake-agents", "fake-claude.ts"));
const PATHENV = pathWith(bin);
if (WIN) process.env.DURE_SECRETS_DIR = join(root, "secrets");
const TG = "123456789:AAH" + "y".repeat(32);
const ME = 555, STRANGER = 999, CHAT = 777;

describe("텔레그램 답장으로 이어서 하기", () => {
  const TOKEN = "rp"; let run: Running;
  const sent: { method: string; body: any; id?: number }[] = [];
  let inbox: any[] = [];   // 다음 getUpdates가 돌려줄 새 메시지
  let upd = 1, msgNo = 100;
  const now = () => Math.floor(Date.now() / 1000);
  const push = (u: any) => inbox.push({ update_id: upd++, ...u });
  const msg = (from: number, text: string, replyTo?: number) => push({ message: { message_id: msgNo++, date: now(), chat: { id: CHAT, type: "private" }, from: { id: from }, text, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } });
  const said = () => sent.filter((s) => s.method === "sendMessage");
  before(async () => {
    const fetchImpl = async (url: string, init: any) => {
      const method = url.split("/").pop()!;
      const body = init.body ? JSON.parse(init.body) : null;
      if (method === "getUpdates") {
        sent.push({ method, body });
        if (!inbox.length) await new Promise((r) => setTimeout(r, 20));
        const out = inbox.filter((u) => u.update_id >= (body?.offset ?? 0)); inbox = [];
        return { ok: true, status: 200, json: async () => ({ ok: true, result: out.length || body?.offset !== undefined ? out : [{ update_id: 0, message: { chat: { id: CHAT } } }] }) };
      }
      const id = method === "sendMessage" ? msgNo++ : undefined;
      sent.push({ method, body, id });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: id !== undefined ? { message_id: id } : true }) };
    };
    run = await startServer({ port: 0, token: TOKEN, webDir: root, homeDir: home, dataDir: data, pathEnv: PATHENV, fetchImpl, replyWaitSec: 0, notifyGapMs: 0 });
  });
  after(async () => { await run.close(); });
  const call = (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => new Promise((ok, fail) => {
    const d = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port: run.port, path, method, headers: { host: `127.0.0.1:${run.port}`, cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}`, ...(d ? { "content-type": "application/json" } : {}) } }, (res) => {
      let s = ""; res.setEncoding("utf8"); res.on("data", (c) => (s += c)); res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(s || "null") }));
    });
    req.on("error", fail); if (d) req.write(d); req.end();
  });
  const wait = async (f: () => unknown, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms && !f()) await new Promise((r) => setTimeout(r, 20)); assert.ok(f(), "기다리던 일이 일어나지 않음"); };

  test("내 계정 확인 → 알림 단추로 허용 → 알림에 답장하면 그 대화로, 남의 말 · 위험한 일은 안 됨", async () => {
    // 연결 · 켜기 전에는 가져오지 않는다
    assert.equal((await call("POST", "/api/notify/telegram/verify")).status, 400, "텔레그램 연결 전");
    assert.equal((await call("PUT", "/api/notify/telegram", { value: TG })).status, 200);
    await call("PUT", "/api/settings", { settings: { notifyReply: true } });
    let st = (await call("GET", "/api/notify")).json.reply.telegram;
    assert.deepEqual([st.verified, st.code], [false, null]);
    const before0 = sent.filter((s) => s.method === "getUpdates").length;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(sent.filter((s) => s.method === "getUpdates").length, before0, "계정 확인 전에는 가져오지 않음");

    // 6자리: 틀린 숫자는 무시, 맞으면 그 계정만 기억
    const { code } = (await call("POST", "/api/notify/telegram/verify")).json;
    assert.match(code, /^\d{6}$/);
    msg(STRANGER, code === "000000" ? "111111" : "000000");
    msg(ME, code.slice(0, 3) + " " + code.slice(3));
    await wait(() => said().some((s) => /연결됐어요/.test(s.body.text)));
    assert.equal(String(said().find((s) => /연결됐어요/.test(s.body.text))!.body.chat_id), String(CHAT));
    st = (await call("GET", "/api/notify")).json.reply.telegram;
    assert.deepEqual([st.verified, st.code], [true, null], "숫자는 한 번만");
    if (!WIN) assert.ok(!readFileSync(vault, "utf8").includes(code), "숫자는 저장하지 않음");

    // 대화 하나 열고 "설치"(주의) → 확인 필요 알림에 허용 · 거부 단추
    const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
    const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok) => ws.on("open", ok));
    ws.send(JSON.stringify({ t: "open", paneId: "r1", agent: "claude", folder: "~/빵집", title: "빵집" }));
    await wait(() => got.some((m) => m.t === "opened"));
    ws.send(JSON.stringify({ t: "send", paneId: "r1", text: "부품 설치해 줘" }));
    await wait(() => said().some((s) => s.body.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data));
    const ask = said().find((s) => s.body.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data)!;
    const [allowBtn, denyBtn] = ask.body.reply_markup.inline_keyboard[0];
    assert.deepEqual([allowBtn.text, denyBtn.text], ["허용", "거부"]);
    assert.match(allowBtn.callback_data, /^a:[0-9a-f]{12}$/);
    assert.ok(!JSON.stringify(ask.body).includes("npm install"), "명령은 보내지 않음");
    const askMsg = ask.id!;

    // 남이 누르면 거절, 내가 누르면 허용 (기록엔 "메신저에서")
    push({ callback_query: { id: "cq1", from: { id: STRANGER }, data: allowBtn.callback_data, message: { message_id: askMsg, chat: { id: CHAT } } } });
    await wait(() => sent.some((s) => s.method === "answerCallbackQuery" && s.body.callback_query_id === "cq1"));
    assert.match(sent.find((s) => s.body?.callback_query_id === "cq1")!.body.text, /받지 않아요/);
    assert.ok(!got.some((m) => m.e?.type === "permission-done"));
    push({ callback_query: { id: "cq2", from: { id: ME }, data: allowBtn.callback_data, message: { message_id: askMsg, chat: { id: CHAT } } } });
    await wait(() => got.some((m) => m.e?.type === "permission-done"));
    assert.deepEqual(got.find((m) => m.e?.type === "permission-done").e.via, "messenger");
    await wait(() => sent.some((s) => s.method === "editMessageReplyMarkup" && s.body.message_id === askMsg));   // 단추를 지워 두 번 못 누르게
    await wait(() => got.some((m) => m.e?.type === "status" && m.e.status === "done"));
    await wait(() => said().some((s) => /일을 끝냈어요/.test(s.body.text)));
    assert.ok(!said().some((s) => /실행했어요/.test(s.body.text)), "에이전트의 답은 메신저로 안 보냄");

    // 끝난 알림에 답장 → 그 대화로 부탁 (메신저에서)
    const notifs = said().filter((s) => /일을 끝냈어요/.test(s.body.text));
    assert.equal(notifs.length, 1);
    // 번호 기록은 알림을 보낸 뒤 파일에 쓴다. 느린 컴퓨터(윈도우 CI)에서는 조금 늦게 쓰일 수 있다
    const readLinks = () => { try { return JSON.parse(readFileSync(join(data, "msg-links.json"), "utf8")); } catch { return {}; } };
    await wait(() => Object.keys(readLinks()).length >= 2);
    const links = readLinks();
    if (!WIN) assert.equal(statSync(join(data, "msg-links.json")).mode & 0o777, 0o600);
    assert.deepEqual(Object.keys(links).map(Number).sort(), [askMsg, notifs[0].id].sort(), "알림 메시지 번호만 기억");
    assert.ok(Object.values(links).every((v: any) => v.pane === "r1"));
    const lastLink = notifs[0].id!;
    msg(STRANGER, "남이 보낸 부탁", lastLink);
    msg(ME, "메뉴에 가격도 넣어 줘", lastLink);
    await wait(() => got.some((m) => m.e?.type === "you" && m.e.via === "messenger"));
    const you = got.filter((m) => m.e?.type === "you" && m.e.via === "messenger").map((m) => m.e.text);
    assert.deepEqual(you, ["메뉴에 가격도 넣어 줘"], "내 계정 답장만");
    await wait(() => said().some((s) => /받았어요\. "빵집"에 보냈어요/.test(s.body.text)));

    // 답장이 아니면 안내만
    msg(ME, "아무 말");
    await wait(() => said().some((s) => /알림에 답장해 주세요/.test(s.body.text)));

    // 위험한 일: 단추 없이 안내 한 줄
    await wait(() => got.filter((m) => m.e?.type === "status" && m.e.status === "done").length >= 2);
    ws.send(JSON.stringify({ t: "send", paneId: "r1", text: "dist 지워줘" }));
    await wait(() => said().some((s) => /위험한 일은 메신저에서 허용할 수 없어요/.test(s.body.text)));
    const danger = said().find((s) => /위험한 일은 메신저에서/.test(s.body.text))!;
    assert.ok(!JSON.stringify(danger.body).includes("callback_data"), "위험한 일엔 허용 단추가 없음");
    ws.send(JSON.stringify({ t: "permission", paneId: "r1", id: got.find((m) => m.e?.type === "permission" && /rm|지우/.test(JSON.stringify(m.e)))?.e.id, allow: false }));
    ws.close();

    // 끄면 더 가져오지 않는다
    await call("PUT", "/api/settings", { settings: { notifyReply: false } });
    await new Promise((r) => setTimeout(r, 120));
    const n1 = sent.filter((s) => s.method === "getUpdates").length;
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(sent.filter((s) => s.method === "getUpdates").length - n1 <= 1, "끄면 멈춤");
  });

  test("틀린 숫자 5번이면 그 숫자는 버린다, 연결을 끊으면 확인한 계정도 지운다", async () => {
    await call("PUT", "/api/settings", { settings: { notifyReply: true } });
    const { code } = (await call("POST", "/api/notify/telegram/verify")).json;
    const wrong = code === "123456" ? "654321" : "123456";
    for (let i = 0; i < 5; i++) msg(STRANGER, wrong);
    // 느린 컴퓨터(윈도우 CI)에서는 다섯 개를 다 읽는 데 300ms가 넘게 걸린다
    const codeNow = async () => (await call("GET", "/api/notify")).json.reply.telegram.code;
    for (const t = Date.now(); Date.now() - t < 5000 && (await codeNow()) !== null;) await new Promise((r) => setTimeout(r, 50));
    assert.equal(await codeNow(), null);
    msg(STRANGER, code);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!said().some((s) => String(s.body.chat_id) === String(CHAT) && /연결됐어요/.test(s.body.text) && sent.indexOf(s) > sent.length - 5), "버린 숫자로는 연결 안 됨");
    assert.equal((await call("DELETE", "/api/notify/telegram")).status, 200);
    assert.equal((await call("GET", "/api/notify")).json.reply.telegram.verified, false);
    if (!WIN) assert.ok(!existsSync(vault) || !readFileSync(vault, "utf8").includes("telegram-user"));
    await call("PUT", "/api/settings", { settings: { notifyReply: false } });
  });
});

// ---------- 디스코드 봇: 가짜 게이트웨이(웹소켓 모양) + 가짜 디스코드 API ----------
describe("디스코드 봇으로 답장 이어서 하기", () => {
  const TOKEN = "dc"; let run: Running;
  const BOT_TOKEN = "MTI3" + "x".repeat(22) + ".GaBcDe." + "y".repeat(38);
  const WEBHOOK = "https://discord.com/api/webhooks/123456789/" + "z".repeat(40);
  const ME = "4001", STRANGER = "4002", BOT = "900", APP = "800", CH = "7001", OTHER = "7002";
  let flags = 0, closeWith = 0, seq = 2, mid = 5000;
  const rest: { method: string; path: string; body: any; id?: string }[] = [];
  const hooks: any[] = [];
  class FakeSock {
    url: string; sent: any[] = []; closed = false;
    onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null;
    constructor(url: string) { this.url = url; socks.push(this); setTimeout(() => this.recv({ op: 10, d: { heartbeat_interval: 45000 } }), 5); }
    recv(p: unknown) { if (!this.closed) this.onmessage?.({ data: JSON.stringify(p) }); }
    send(s: string) {
      const p = JSON.parse(s); this.sent.push(p);
      if (p.op === 2) {
        if (closeWith) { const c = closeWith; setTimeout(() => { this.closed = true; this.onclose?.({ code: c }); }, 5); return; }
        setTimeout(() => this.recv({ op: 0, t: "READY", s: 1, d: { session_id: "s1", resume_gateway_url: "wss://gateway-us-east1-b.discord.gg", user: { id: BOT } } }), 5);
      }
    }
    close() { if (this.closed) return; this.closed = true; setTimeout(() => this.onclose?.({ code: 1000 }), 0); }
  }
  const socks: FakeSock[] = [];
  const live = () => socks.filter((s) => !s.closed).at(-1);
  const dmsg = (from: string, channel: string, content: string, replyTo?: string) => live()!.recv({ op: 0, t: "MESSAGE_CREATE", s: seq++, d: { id: String(mid++), channel_id: channel, author: { id: from }, content, ...(replyTo ? { message_reference: { message_id: replyTo } } : {}) } });
  const press = (from: string, custom: string, msgId: string, id: string) => live()!.recv({ op: 0, t: "INTERACTION_CREATE", s: seq++, d: { id, token: "itok_" + "q".repeat(20), type: 3, channel_id: CH, member: { user: { id: from } }, data: { custom_id: custom }, message: { id: msgId } } });
  const posts = (ch = CH) => rest.filter((r) => r.method === "POST" && r.path === `/channels/${ch}/messages`);
  before(async () => {
    const fetchImpl = async (url: string, init: any) => {
      const body = init.body ? JSON.parse(init.body) : null;
      if (url.startsWith("https://discord.com/api/webhooks/")) { hooks.push(body); return { ok: true, status: 204, json: async () => { throw new Error("빈 답"); } }; }
      assert.equal(init.headers.authorization, `Bot ${BOT_TOKEN}`);
      const path = url.replace("https://discord.com/api/v10", "");
      const id = path.endsWith("/messages") ? String(mid++) : undefined;
      rest.push({ method: init.method, path, body, id });
      const json = path === "/users/@me" ? { id: BOT, username: "내 두레" } : path === "/applications/@me" ? { id: APP, flags }
        : path === "/users/@me/guilds" ? [{ id: "1" }] : path === `/channels/${CH}` ? { id: CH, name: "두레-알림" } : id ? { id } : {};
      return { ok: true, status: 200, json: async () => json };
    };
    run = await startServer({ port: 0, token: TOKEN, webDir: root, homeDir: home, dataDir: join(root, "data-dc"), pathEnv: PATHENV, fetchImpl, notifyGapMs: 0, discordSocket: (u) => new FakeSock(u) });
  });
  after(async () => { await run.close(); });
  const call = (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => new Promise((ok, fail) => {
    const d = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port: run.port, path, method, headers: { host: `127.0.0.1:${run.port}`, cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}`, ...(d ? { "content-type": "application/json" } : {}) } }, (res) => {
      let s = ""; res.setEncoding("utf8"); res.on("data", (c) => (s += c)); res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(s || "null") }));
    });
    req.on("error", fail); if (d) req.write(d); req.end();
  });
  const wait = async (f: () => unknown, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms && !f()) await new Promise((r) => setTimeout(r, 20)); assert.ok(f(), "기다리던 일이 일어나지 않음"); };

  test("봇 연결 → 채널에 숫자 → 알림은 봇으로, 단추 · 답장은 내 계정 · 내 채널만", async () => {
    // 웹후크로 알림만 받던 사람
    assert.equal((await call("PUT", "/api/notify/discord", { value: WEBHOOK })).status, 200);
    // Message Content를 켜지 않은 봇은 넣지 않는다
    let r = await call("PUT", "/api/notify/discord-bot", { value: BOT_TOKEN });
    assert.equal(r.status, 400); assert.match(r.json.error, /Message Content Intent/);
    assert.equal((await call("GET", "/api/notify")).json.discordBot.connected, false);
    assert.equal((await call("PUT", "/api/notify/discord-bot", { value: "틀린 모양" })).status, 400);
    flags = 1 << 19;
    r = await call("PUT", "/api/notify/discord-bot", { value: BOT_TOKEN });
    assert.equal(r.status, 200);
    assert.equal(r.json.discordBot.name, "내 두레");
    assert.equal(r.json.discordBot.invite, `https://discord.com/oauth2/authorize?client_id=${APP}&scope=bot&permissions=84992`);
    assert.ok(!JSON.stringify(r.json).includes(BOT_TOKEN), "토큰은 돌려주지 않음");
    assert.equal((await call("GET", "/api/notify?guilds=1")).json.discordBot.guilds, 1);

    // 확인 전에는 게이트웨이에 붙지 않고, 알림은 웹후크로
    await call("PUT", "/api/settings", { settings: { notifyReply: true } });
    await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(socks.length, 0, "계정 확인 전에는 연결하지 않음");
    await call("POST", "/api/notify/discord/test");
    assert.equal(hooks.length, 1); assert.equal(posts().length, 0);

    // 숫자: 남의 틀린 숫자 무시, 내가 채널에 보내면 그 계정 · 그 채널을 기억
    const { code } = (await call("POST", "/api/notify/discord/verify")).json;
    assert.match(code, /^\d{6}$/);
    await wait(() => live()?.sent.some((p) => p.op === 2));
    const id = live()!.sent.find((p) => p.op === 2);
    assert.equal(id.d.intents, (1 << 9) | (1 << 15));
    assert.ok(live()!.url.startsWith("wss://gateway.discord.gg/"));
    await new Promise((ok) => setTimeout(ok, 30));
    dmsg(STRANGER, CH, code === "000000" ? "111111" : "000000");
    dmsg(ME, CH, code);
    await wait(() => posts().some((p) => /연결됐어요/.test(p.body.content)));
    const st = (await call("GET", "/api/notify")).json;
    assert.deepEqual([st.reply.discord.verified, st.reply.discord.code, st.discordBot.verified, st.discordBot.channel, st.channels.discord], [true, null, true, "두레-알림", true]);

    // 이제 알림은 봇으로 (웹후크는 쉰다)
    await call("POST", "/api/notify/discord/test");
    assert.equal(hooks.length, 1, "웹후크로는 더 보내지 않음");
    assert.ok(posts().some((p) => p.body.embeds?.[0]?.title === "시험으로 보낸 알림이에요"));

    // 확인 필요 알림에 허용 · 거부 단추
    const ws = new WebSocket(`ws://127.0.0.1:${run.port}/ws`, { headers: { cookie: `dure_token=${TOKEN}`, origin: `http://127.0.0.1:${run.port}` } });
    const got: any[] = []; ws.on("message", (m) => got.push(JSON.parse(String(m))));
    await new Promise((ok) => ws.on("open", ok));
    ws.send(JSON.stringify({ t: "open", paneId: "d1", agent: "claude", folder: "~/빵집", title: "빵집" }));
    await wait(() => got.some((m) => m.t === "opened"));
    ws.send(JSON.stringify({ t: "send", paneId: "d1", text: "부품 설치해 줘" }));
    await wait(() => posts().some((p) => p.body.components?.[0]?.components?.[0]?.custom_id));
    const ask = posts().find((p) => p.body.components?.[0]?.components?.[0]?.custom_id)!;
    const [allowBtn, denyBtn] = ask.body.components[0].components;
    assert.deepEqual([allowBtn.label, allowBtn.style, denyBtn.label, denyBtn.style], ["허용", 3, "거부", 4]);
    assert.match(allowBtn.custom_id, /^a:[0-9a-f]{12}$/);
    assert.ok(!JSON.stringify(ask.body).includes("npm install"), "명령은 보내지 않음");
    assert.deepEqual(ask.body.allowed_mentions, { parse: [] });

    // 남이 누르면 그 사람에게만 거절, 내가 누르면 허용 · 단추 지움
    press(STRANGER, allowBtn.custom_id, ask.id!, "i1");
    await wait(() => rest.some((x) => x.path.startsWith("/interactions/i1/")));
    const no = rest.find((x) => x.path.startsWith("/interactions/i1/"))!;
    assert.deepEqual([no.body.type, no.body.data.flags], [4, 64]); assert.match(no.body.data.content, /받지 않아요/);
    assert.ok(!got.some((m) => m.e?.type === "permission-done"));
    press(ME, allowBtn.custom_id, ask.id!, "i2");
    await wait(() => got.some((m) => m.e?.type === "permission-done"));
    assert.equal(got.find((m) => m.e?.type === "permission-done").e.via, "messenger");
    await wait(() => rest.some((x) => x.path.startsWith("/interactions/i2/")));
    assert.equal(rest.find((x) => x.path.startsWith("/interactions/i2/"))!.body.type, 7);
    await wait(() => posts().some((p) => /허용: /.test(p.body.content ?? "")));

    // 끝난 알림에 답장: 내 계정 · 내 채널만 그 대화로
    await wait(() => posts().some((p) => p.body.embeds?.[0]?.title === "일을 끝냈어요"));
    const done = posts().find((p) => p.body.embeds?.[0]?.title === "일을 끝냈어요")!;
    if (!WIN) assert.equal(statSync(join(root, "data-dc", "msg-links-discord.json")).mode & 0o777, 0o600);
    dmsg(STRANGER, CH, "남이 보낸 부탁", done.id);
    dmsg(ME, OTHER, "다른 채널에서 보낸 부탁", done.id);
    dmsg(ME, CH, "메뉴에 가격도 넣어 줘", done.id);
    await wait(() => got.some((m) => m.e?.type === "you" && m.e.via === "messenger"));
    await wait(() => posts().some((p) => /받았어요\. "빵집"에 보냈어요/.test(p.body.content ?? "")));
    assert.deepEqual(got.filter((m) => m.e?.type === "you" && m.e.via === "messenger").map((m) => m.e.text), ["메뉴에 가격도 넣어 줘"]);
    assert.equal(posts(OTHER).length, 0, "다른 채널에는 답하지 않음");
    assert.equal(posts().find((p) => /받았어요/.test(p.body.content ?? ""))!.body.message_reference.message_id !== undefined, true);

    // 위험한 일: 단추 없이 안내 한 줄
    await wait(() => got.filter((m) => m.e?.type === "status" && m.e.status === "done").length >= 2);
    ws.send(JSON.stringify({ t: "send", paneId: "d1", text: "dist 지워줘" }));
    await wait(() => posts().some((p) => /위험한 일은 메신저에서 허용할 수 없어요/.test(p.body.embeds?.[0]?.description ?? "")));
    const danger = posts().find((p) => /위험한 일은 메신저에서/.test(p.body.embeds?.[0]?.description ?? ""))!;
    assert.ok(!JSON.stringify(danger.body).includes("custom_id"), "위험한 일엔 허용 단추가 없음");
    ws.send(JSON.stringify({ t: "permission", paneId: "d1", id: got.find((m) => m.e?.type === "permission" && /rm|지우/.test(JSON.stringify(m.e)))?.e.id, allow: false }));
    ws.close();

    // 봇을 끊으면 게이트웨이도 닫고, 알림은 다시 웹후크로
    assert.equal((await call("DELETE", "/api/notify/discord-bot")).status, 200);
    await wait(() => !live());
    const after = (await call("GET", "/api/notify")).json;
    assert.deepEqual([after.discordBot.connected, after.reply.discord.verified, after.channels.discord], [false, false, true]);
    if (!WIN) assert.ok(!readFileSync(vault, "utf8").includes("discord-user") && !readFileSync(vault, "utf8").includes(BOT_TOKEN));
    await call("POST", "/api/notify/discord/test");
    assert.equal(hooks.length, 2);
  });

  test("Message Content를 끈 채로 붙으면 이유를 알려 주고 다시 붙지 않는다", async () => {
    await call("PUT", "/api/notify/discord-bot", { value: BOT_TOKEN });
    closeWith = 4014;
    const n0 = socks.length;
    await call("POST", "/api/notify/discord/verify");
    const t0 = Date.now(); let st: any;
    while (Date.now() - t0 < 3000) { st = (await call("GET", "/api/notify")).json.reply.discord; if (st.error) break; await new Promise((r) => setTimeout(r, 30)); }
    assert.match(st.error, /Message Content Intent/);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(socks.length, n0 + 1, "다시 붙지 않음");
    closeWith = 0;
    await call("DELETE", "/api/notify/discord-bot");
    await call("PUT", "/api/settings", { settings: { notifyReply: false } });
  });
});
