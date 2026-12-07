// 묶음: 묶은 창의 에이전트들이 실제로 같이 일하게 하는 규칙.
// 여기에는 상태가 없는 계산만 둔다 (검사하기 쉽게). 실제로 보내고 넘기는 일은 sessions.ts.
import { basename } from "node:path";
import type { AgentEvent } from "./adapters/types.ts";
import { t } from "./i18n.ts";

export type Way = "split" | "together";
export interface Group { id: string; name: string; way: Way; maker: string; members: string[]; auto: boolean; color: string }
export type Role = "maker" | "reviewer" | "together";

/** 부탁 하나에 대한 주고받기 진행 상태 */
export interface Run {
  request: string;
  round: number;      // 넘긴 횟수 (만들기→검토 1번, 검토→만들기 1번)
  tokens: number;     // 이 부탁에 쓴 토큰 (입력+출력+캐시 만들기)
  step: "make" | "review" | "fix" | "await-review" | "stopped" | "passed";
  startAt: Record<string, number>;   // 창마다 이 부탁을 시작한 기록 위치 (바뀐 파일·답을 뽑을 때)
  reviews: Record<string, { ok: boolean | null; fixes: string[] }>;
  pending?: { to: "reviewers" } | { to: "maker"; fixes: string[] };   // 상한에 걸려 멈춘 다음 할 일
}

export const LIMIT = { rounds: 2, tokens: 150_000 };   // 부탁 하나당 넘기기 횟수 · 토큰 상한
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** 화면이 보낸 프로젝트(묶음) 목록을 검사한다: 있는 창만, 창 하나는 한 프로젝트에만, 한 창 이상.
    같이 일하기(역할·넘기기)는 두 창 이상일 때만 sessions.ts가 켠다 */
export function cleanGroups(raw: unknown, known: Set<string>): Group[] {
  const out: Group[] = [];
  const used = new Set<string>();
  for (const g of Array.isArray(raw) ? raw.slice(0, 50) : []) {
    if (!g || typeof g.id !== "string" || !ID.test(g.id) || out.some((x) => x.id === g.id)) continue;
    const members = (Array.isArray(g.members) ? g.members : []).filter((p: unknown) => typeof p === "string" && known.has(p) && !used.has(p));
    if (members.length < 1) continue;
    members.forEach((p: string) => used.add(p));
    out.push({
      id: g.id, name: String(g.name ?? t("프로젝트")).slice(0, 60) || t("프로젝트"),
      way: g.way === "together" ? "together" : "split",
      maker: members.includes(g.maker) ? g.maker : members[0],
      members, auto: g.auto !== false,
      color: typeof g.color === "string" && COLOR.test(g.color) ? g.color.toLowerCase() : "",
    });
  }
  return out;
}

export function roleOf(g: Group | undefined, paneId: string): Role | null {
  if (!g) return null;
  if (g.way === "together") return "together";
  return g.maker === paneId ? "maker" : "reviewer";
}

/** 마지막 답 (마지막 말풍선의 글) */
export function lastAnswer(log: AgentEvent[], from = 0): string {
  let start = -1;
  for (let i = log.length - 1; i >= from; i--) if (log[i].type === "message-start") { start = i; break; }
  if (start < 0) start = from;
  return log.slice(start).filter((e): e is Extract<AgentEvent, { type: "text" }> => e.type === "text").map((e) => e.delta).join("").trim();
}

/** 바뀐 파일 이름 (도구 기록에서) */
export function changedFiles(log: AgentEvent[], from = 0): string[] {
  const out = new Set<string>();
  for (const e of log.slice(from)) {
    // 글(번역됨)이 아니라 도구 종류로 판단한다
    if (e.type === "tool" && e.file && /^(Write|Edit|MultiEdit)$/.test(e.name)) out.add(basename(e.file));
    if (e.type === "tool" && e.name === "Bash") { const m = e.summary.match(/>{1,2}\s*['"]?([^\s'"]+)\s*$/); if (m) out.add(basename(m[1])); }
  }
  return [...out].slice(0, 8);
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const oneLine = (s: string) => s.replace(/```[\s\S]*?```/g, " ").replace(/\s+/g, " ").trim();

// i18n? 에이전트에게 보내는 말 (아래 digestLine·digest·roleLine·REVIEW_HOW·reviewRequest·fixRequest 모두)
/** 다른 창에서 있었던 일 한 줄 (모델을 부르지 않고 기록에서 뽑음). 창 하나당 600자 */
export function digestLine(name: string, role: string, log: AgentEvent[], from: number): string {
  const part = log.slice(from);
  const asks = part.filter((e): e is Extract<AgentEvent, { type: "you" }> => e.type === "you").slice(-2).map((e) => `"${clip(oneLine(e.text), 100)}"`);
  const files = changedFiles(log, from);
  const answer = part.some((e) => e.type === "text") ? clip(oneLine(lastAnswer(log, from)), 220) : "";
  if (!asks.length && !files.length && !answer) return "";
  const bits = [asks.length ? `부탁 ${asks.join(", ")}` : "", files.length ? `바꾼 파일 ${files.join(", ")}` : "", answer ? `답 "${answer}"` : ""].filter(Boolean);
  return clip(`- ${name}(${role}): ${bits.join(" · ")}`, 600);
}

/** 묶음 소식 묶기: 전체 1,500자 */
export function digest(lines: string[]): string {
  const body = lines.filter(Boolean).join("\n");
  return body ? clip(`[묶음 소식: 다른 창에서 있었던 일이에요. 참고만 하세요]\n${body}`, 1500) : "";
}

export function roleLine(role: Role, others: string[]): string {
  const who = others.join(", ");
  if (role === "maker") return `[역할] 당신은 이 묶음의 만들기 담당이에요. ${who}가 결과를 읽고 검토해요.`;
  if (role === "reviewer") return "[역할] 당신은 검토 담당이에요. 파일을 고치거나 명령을 실행하지 말고, 읽고 검토만 하세요.";
  return `[역할] 이 묶음은 같이 고치는 방식이에요. ${who}도 같은 일을 해요.`;
}

const REVIEW_HOW = '끝에 꼭 이 모양으로 결과를 적어 주세요 (고칠 것이 없으면 ok를 true로, 있으면 false로 하고 fixes에 짧게):\n```dure-review\n{"ok": true, "fixes": []}\n```';

export function reviewRequest(makerName: string, request: string, files: string[], answer: string): string {
  return [`[검토 요청] ${makerName}가 일을 끝냈어요. 파일을 고치지 말고 읽고 검토만 해 주세요.`,
    request ? `부탁: ${clip(oneLine(request), 300)}` : "",
    files.length ? `바뀐 파일: ${files.join(", ")}` : "",
    answer ? `${makerName}의 답: ${clip(oneLine(answer), 600)}` : "",
    REVIEW_HOW].filter(Boolean).join("\n");
}

export function fixRequest(reviewers: string[], fixes: string[]): string {
  return [`[검토 결과] ${reviewers.join(", ")}가 고칠 것을 찾았어요. 고친 뒤 무엇을 바꿨는지 짧게 알려 주세요.`, ...fixes.slice(0, 12).map((f) => `- ${clip(f, 200)}`)].join("\n");
}

/** 검토 담당의 답에서 결과 명세를 읽는다. 없으면 null */
export function parseReview(text: string): { ok: boolean; fixes: string[] } | null {
  const m = [...text.matchAll(/```dure-review\s*\n([\s\S]*?)```/g)].pop();
  if (!m) return null;
  try {
    const j = JSON.parse(m[1]);
    const fixes = Array.isArray(j.fixes) ? j.fixes.filter((f: unknown) => typeof f === "string" && f.trim()).map((f: string) => f.trim().slice(0, 300)).slice(0, 12) : [];
    return { ok: j.ok === true && !fixes.length, fixes };
  } catch { return null; }
}

export const canHandoff = (r: Run) => r.round < LIMIT.rounds && r.tokens < LIMIT.tokens;
