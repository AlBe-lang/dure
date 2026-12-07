// 권한 질문 분류: 에이전트가 물어 온 일을 위험 / 주의 / 보통으로 나누고 쉬운 말로 바꾼다.
// 규칙 표로만 판단한다 (모델을 다시 부르지 않음 → 토큰 0).
// 판단이 애매하면 한 단계 더 조심스러운 쪽으로 둔다.
import { basename, isAbsolute, join, resolve, sep, win32 } from "node:path";
import { t } from "./i18n.ts";

export type Level = "danger" | "caution" | "normal";

export interface Classified {
  level: Level;
  title: string;          // "~해도 될까요?"
  plain: string;          // 무슨 일인지 쉬운 말 한두 문장
  reasons: string[];      // 이렇게 분류한 이유 (카드에 작게)
  cmd: string;            // 실제로 실행·기록될 내용 (펼쳐 보기)
  ruleKey: string | null; // "항상 허용"에 쓰는 열쇠. 위험이면 null (기억하지 않음)
}

const DELETE = /(^|[;&|]\s*|\s)(rm|rmdir|unlink|shred|srm|trash)(\s|$)/;
// 윈도우: del · erase · rd · Remove-Item(별칭 ri)
const DELETE_WIN = /(^|[;&|]\s*|\s)(del|erase|rd|remove-item|ri)(\s|$)/i;
const DELETE_OTHER = /\bfind\b.*\s-delete\b|\bgit\s+(clean|reset\s+--hard|checkout\s+--\s|restore\b)|\bgit\s+branch\s+-D\b/;
const PUSH = /\bgit\s+push\b/;
const SUDO_WIN = /(^|[;&|]\s*)runas\s|start-process\b[^;|&]*-verb\s+runas|\breg(\.exe)?\s+(add|delete|import|load)\b|\bset-executionpolicy\b|\bbcdedit\b|\bdiskpart\b|\bformat(\.com)?\s+[a-z]:|\bschtasks\b[^;|&]*\/create|\bsc(\.exe)?\s+(create|config|delete)\b|\bnew-service\b|\bicacls\b|\btakeown\b|\bsetx\b|\bset-itemproperty\b[^;|&]*hk(lm|cu):/i;
const PIPE_SHELL_WIN = /\b(iwr|irm|invoke-webrequest|invoke-restmethod|curl|wget)\b[^;]*\|\s*(iex|invoke-expression)\b|\b(iex|invoke-expression)\s*\(?\s*\(?\s*(new-object\s+(system\.)?net\.webclient|iwr|irm|invoke-webrequest|invoke-restmethod)/i;
const SEND_WIN = /\b(invoke-webrequest|iwr|invoke-restmethod|irm)\b[^;|&]*(-method\s+(post|put|patch|delete)|-infile\b|-body\b)/i;
const SUDO = /(^|[;&|]\s*)(sudo|su)\s|\bchmod\s+-R\b|\bchown\b|\bdiskutil\b|\bmkfs\b|\bdd\s+if=|\blaunchctl\b|\bcrontab\b|\bdefaults\s+write\b/;
const PIPE_SHELL = /\b(curl|wget)\b[^|;]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?|node)\b/;
const SEND = /\bcurl\b.*(\s-(d|F|T)\b|\s--data|\s--form|\s--upload-file|\s-X\s*(POST|PUT|PATCH|DELETE))|\bwget\b.*--post|\b(scp|sftp|ssh|nc|ncat|telnet|ftp)\s|\brsync\b.*\s\S+:/;
const INSTALL = /\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci)\b|\bnpx\s|\bpip3?\s+install\b|\buv\s+(add|pip\s+install|sync)\b|\bbrew\s+(install|upgrade)\b|\bgem\s+install\b|\bcargo\s+(install|add)\b|\bgo\s+(get|install)\b/;
const NETWORK_READ = /\b(curl|wget)\b/;
const INSTALL_WIN = /\b(winget|choco|scoop)\s+(install|upgrade)\b|\binstall-(module|package|script)\b/i;
const NETWORK_READ_WIN = /\b(iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer)\b/i;
const WRITE_VERB_WIN = /\b(copy|xcopy|robocopy|move|ren|rename|md|new-item|ni|set-content|add-content|out-file|copy-item|cpi|move-item|mi|rename-item|rni)\b/i;
const WRITE_VERB = /\b(mv|cp|touch|mkdir|tee|ln|chmod|truncate|install)\b|>{1,2}/;
const SECRET = /(^|[\/\s'"=<])(\.env(\.|$|\s)|\.ssh\/|\.aws\/|\.gnupg\/|id_rsa|id_ed25519|credentials|\.npmrc|\.netrc|\.git-credentials|Keychains\/|\.ssh\\|\.aws\\|appdata\\roaming\\microsoft\\(credentials|protect)\\)/i;

function inside(p: string, cwd: string): boolean {
  // 둘 다 같은 모양으로 (윈도우: / → \, 드라이브 글자·대소문자 무시)
  const norm = (x: string) => (process.platform === "win32" ? x.toLowerCase() : x);
  const r = norm(resolve(cwd, p)), c = norm(resolve(cwd));
  return r === c || r.startsWith(c.endsWith(sep) ? c : c + sep);
}

/** 명령 안에서 경로처럼 보이는 것 중 작업 폴더 밖인 것 */
export function outsidePaths(command: string, cwd: string, home: string): string[] {
  const out: string[] = [];
  for (const raw of command.split(/[\s;&|<>()'"]+/)) {
    if (!raw || raw === "/dev/null" || raw.startsWith("-") || raw.includes("://")) continue;
    let p: string | null = null;
    if (/^(%[a-z_]+%|\$env:[a-z_]+)/i.test(raw)) { out.push(raw); continue; }   // 윈도우 환경 변수 경로는 어디인지 몰라 밖으로 본다
    if (raw === "~" || raw.startsWith("~/") || raw.startsWith("~\\")) p = join(home, raw.slice(2));
    else if (/^[a-z]:[\\/]/i.test(raw) || raw.startsWith("\\\\")) {   // C:\… · \\서버\…: 윈도우 방식으로 비교 (대소문자 무시)
      const r = win32.resolve(raw).toLowerCase(), c = win32.resolve(cwd).toLowerCase();
      if (!(r === c || r.startsWith(c + "\\"))) out.push(raw);
      continue;
    }
    else if (isAbsolute(raw)) p = raw;
    else if (raw === ".." || raw.startsWith("../") || raw.includes("/../")) p = resolve(cwd, raw);
    if (p && !inside(p, cwd)) out.push(raw);
  }
  return out;
}

/** "항상 허용" 열쇠: Bash는 첫 단어(설치 명령은 두 단어), 파일 도구는 도구 이름 */
export function bashKey(command: string): string {
  const words = command.trim().split(/\s+/);
  const two = ["npm", "pnpm", "yarn", "bun", "pip", "pip3", "uv", "brew", "git", "cargo", "go", "python", "python3", "node"];
  return two.includes(words[0]) && words[1] ? `${words[0]} ${words[1]}` : words[0] ?? "";
}

export function classify(tool: string, input: Record<string, unknown>, cwd: string, home: string, platform: NodeJS.Platform = process.platform): Classified {
  const win = platform === "win32";   // 윈도우 명령(del · Remove-Item · reg …)은 윈도우에서만 본다 (짧은 단어라 다른 곳에선 오탐)
  const reasons: string[] = [];
  if (tool === "Bash") {
    const command = String(input.command ?? "");
    const desc = typeof input.description === "string" && input.description ? input.description : "";
    const outside = outsidePaths(command, cwd, home);
    const key = `Bash:${bashKey(command)}`;
    const danger = (title: string, plain: string, why: string) =>
      ({ level: "danger" as const, title, plain, reasons: [why, ...reasons], cmd: command, ruleKey: null });

    if (PIPE_SHELL.test(command) || (win && PIPE_SHELL_WIN.test(command))) return danger(t("인터넷에서 받은 것을 바로 실행해도 될까요?"), t("인터넷에서 내려받은 내용을 확인 없이 바로 실행해요. 무엇이 실행될지 미리 알 수 없어요."), t("인터넷에서 받은 것을 바로 실행해요"));
    if (SUDO.test(command) || (win && SUDO_WIN.test(command))) return danger(t("컴퓨터 설정을 바꿔도 될까요?"), t("관리자 권한이나 컴퓨터 전체 설정에 손을 대요. 작업 폴더 밖까지 영향이 갈 수 있어요."), t("관리자 권한·컴퓨터 설정을 바꿔요"));
    if (DELETE.test(command) || DELETE_OTHER.test(command) || (win && DELETE_WIN.test(command))) {
      if (outside.length) reasons.push(t("작업 폴더 밖: {paths}", { paths: outside.slice(0, 3).join(", ") }));
      return danger(t("파일을 지워도 될까요?"), t("파일이나 폴더를 지워요. 휴지통으로 가지 않고 바로 사라져서 되돌리기 어려워요."), t("파일을 지워요"));
    }
    if (PUSH.test(command)) return danger(t("인터넷 저장소에 올려도 될까요?"), t("작업한 내용을 GitHub 같은 인터넷 저장소에 올려요. 다른 사람이 볼 수 있어요."), t("인터넷 저장소에 올려요"));
    if (SEND.test(command) || (win && SEND_WIN.test(command))) return danger(t("인터넷으로 보내도 될까요?"), t("이 컴퓨터의 내용을 다른 컴퓨터나 인터넷 주소로 보내요."), t("인터넷·다른 컴퓨터로 보내요"));
    if (SECRET.test(command)) return danger(t("비밀 정보 파일을 건드려도 될까요?"), t("비밀번호·열쇠가 들어 있을 수 있는 파일을 읽거나 바꿔요."), t("비밀 정보가 든 파일이에요"));
    if (outside.length && (WRITE_VERB.test(command) || (win && WRITE_VERB_WIN.test(command)))) return danger(t("작업 폴더 밖을 바꿔도 될까요?"), t("작업 폴더가 아닌 곳의 파일을 만들거나 옮기거나 바꿔요."), t("작업 폴더 밖: {paths}", { paths: outside.slice(0, 3).join(", ") }));
    if (outside.length) reasons.push(t("작업 폴더 밖 경로가 들어 있어요: {paths}", { paths: outside.slice(0, 3).join(", ") }));
    if (INSTALL.test(command) || (win && INSTALL_WIN.test(command))) return { level: "caution", title: t("필요한 부품을 설치해도 될까요?"), plain: t("인터넷에서 부품(패키지)을 내려받아 이 폴더에 설치해요.") + (desc ? ` (${desc})` : ""), reasons: [t("부품을 설치해요"), ...reasons], cmd: command, ruleKey: key };
    if (NETWORK_READ.test(command) || (win && NETWORK_READ_WIN.test(command))) reasons.push(t("인터넷에서 내용을 받아요"));
    // `… > hello.txt` 처럼 파일에 쓰는 명령 (Codex는 파일을 이렇게 만든다, S2): 제목에 파일 이름을
    const into = command.match(/>{1,2}\s*(['"]?)([^\s'"|;&]+)\1\s*$/);
    if (into && into[2] !== "/dev/null") return { level: "caution", title: t("{name} 파일에 써도 될까요?", { name: basename(into[2]) }), plain: desc || t("명령으로 작업 폴더 안 파일을 만들거나 내용을 써요."), reasons: [t("명령으로 파일에 써요"), ...reasons], cmd: command, ruleKey: key };
    return { level: "caution", title: t("명령을 실행해도 될까요?"), plain: desc ? `${desc}` : t("이 컴퓨터에서 명령을 실행해요."), reasons: [t("명령을 실행해요"), ...reasons], cmd: command, ruleKey: key };
  }

  if (tool === "Write" || tool === "Edit" || tool === "MultiEdit" || tool === "NotebookEdit") {
    const file = String(input.file_path ?? input.notebook_path ?? input.path ?? "");
    const name = basename(file) || t("파일");
    const cmd = tool === "Write" ? `${file}\n\n${String(input.content ?? "").slice(0, 600)}` : `${file}\n\n- ${String(input.old_string ?? "").slice(0, 300)}\n+ ${String(input.new_string ?? "").slice(0, 300)}`;
    if (!file || !inside(file, cwd)) return { level: "danger", title: tool === "Write" ? t("작업 폴더 밖의 {name} 파일을 만들어도 될까요?", { name }) : t("작업 폴더 밖의 {name} 파일을 고쳐도 될까요?", { name }), plain: t("작업 폴더가 아닌 곳의 파일을 바꿔요. 다른 프로그램이나 설정에 영향이 갈 수 있어요."), reasons: [t("작업 폴더 밖이에요")], cmd, ruleKey: null };
    if (SECRET.test(file)) return { level: "danger", title: tool === "Write" ? t("{name} 파일을 만들어도 될까요?", { name }) : t("{name} 파일을 고쳐도 될까요?", { name }), plain: t("비밀번호·열쇠가 들어 있을 수 있는 파일이에요."), reasons: [t("비밀 정보가 든 파일이에요")], cmd, ruleKey: null };
    return { level: "caution", title: tool === "Write" ? t("{name} 파일을 만들어도 될까요?", { name }) : t("{name} 파일을 고쳐도 될까요?", { name }), plain: tool === "Write" ? t("작업 폴더에 파일을 새로 만들거나 덮어써요.") : t("작업 폴더에 있는 파일 내용을 바꿔요."), reasons: [t("작업 폴더 안 파일이에요")], cmd, ruleKey: `${tool === "Write" ? "Write" : "Edit"}:*` };
  }

  if (tool === "WebFetch" || tool === "WebSearch") {
    const what = String(input.url ?? input.query ?? "");
    return { level: "caution", title: t("인터넷에서 찾아봐도 될까요?"), plain: t("인터넷 주소를 열거나 검색해서 내용을 읽어요. 이 컴퓨터의 파일은 보내지 않아요."), reasons: [t("인터넷에서 읽어요")], cmd: what, ruleKey: `${tool}:*` };
  }

  if (tool === "Read" || tool === "Glob" || tool === "Grep" || tool === "LS") {
    const file = String(input.file_path ?? input.path ?? cwd);
    if (SECRET.test(file)) return { level: "danger", title: t("비밀 정보 파일을 읽어도 될까요?"), plain: t("비밀번호·열쇠가 들어 있을 수 있는 파일을 읽어요."), reasons: [t("비밀 정보가 든 파일이에요")], cmd: file, ruleKey: null };
    if (!inside(file, cwd)) return { level: "caution", title: t("작업 폴더 밖 파일을 읽어도 될까요?"), plain: t("작업 폴더가 아닌 곳의 파일을 읽기만 해요. 바꾸지는 않아요."), reasons: [t("작업 폴더 밖이에요")], cmd: file, ruleKey: null };
    return { level: "normal", title: t("파일을 읽어도 될까요?"), plain: t("작업 폴더의 파일을 읽기만 해요."), reasons: [t("읽기만 해요")], cmd: file, ruleKey: `${tool}:*` };
  }

  return { level: "caution", title: t("{tool} 기능을 써도 될까요?", { tool }), plain: t("에이전트가 이 기능을 쓰려고 해요. 무엇을 하는지 펼쳐서 확인해 보세요."), reasons: [t("처음 보는 기능이에요")], cmd: JSON.stringify(input, null, 1).slice(0, 800), ruleKey: null };
}
