// 시작 도우미: 처음 쓰는 사람이 AI 도구를 설치하고 로그인하도록 돕는다.
// 정해 둔 공식 설치 명령만 실행한다 (요청에서 명령을 받지 않는다). 로그인은 창만 띄우고, 비밀번호·코드는 그 창에서 사용자가 직접 넣는다.
// 로그인 확인은 각 도구의 상태 명령이 성공했는지(종료 코드)만 본다. 출력(계정 정보)은 읽거나 넘기지 않는다.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { which } from "./agents/discover.ts";
import { pathDelimiter, resolveLaunch } from "./proc.ts";

export interface SetupItem {
  id: string;
  cmd: string;
  install?: (p: NodeJS.Platform) => { show: string; bin: string; args: string[] } | null;
  login?: string[];    // 로그인 창에서 실행할 인자
  status?: string[];   // 로그인 확인 (성공하면 로그인됨)
  page?: string;       // 설치 명령 대신 공식 받는 곳
}

const CLAUDE_SH = "curl -fsSL https://claude.ai/install.sh | bash";
const CLAUDE_PS = "irm https://claude.ai/install.ps1 | iex";

export const SETUP: SetupItem[] = [
  { id: "claude", cmd: "claude",
    install: (p) => (p === "win32"
      ? { show: CLAUDE_PS, bin: "powershell.exe", args: ["-NoProfile", "-Command", CLAUDE_PS] }
      : { show: CLAUDE_SH, bin: "/bin/bash", args: ["-c", CLAUDE_SH] }),
    login: ["auth", "login"], status: ["auth", "status"] },
  { id: "codex", cmd: "codex",
    install: () => ({ show: "npm install -g @openai/codex", bin: "npm", args: ["install", "-g", "@openai/codex", "--no-fund", "--no-audit"] }),
    login: ["login"], status: ["login", "status"] },
  { id: "antigravity", cmd: "agy", page: "https://antigravity.google/" },
];

/** 에이전트를 더 찾아볼 폴더: Claude Code 공식 설치 위치, 두레를 돌리는 Node 옆(npm으로 설치한 도구) */
export function withSetupDirs(pathEnv: string, homeDir: string, platform: NodeJS.Platform = process.platform, nodeDir = dirname(process.execPath)): string {
  const d = pathDelimiter(platform);
  const have = new Set(pathEnv.split(d));
  const extra = [(platform === "win32" ? win32 : posix).join(homeDir, ".local", "bin"), nodeDir].filter((x) => !have.has(x));
  return [pathEnv, ...extra].filter(Boolean).join(d);
}

export type Runner = (bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<{ code: number; out: string }>;
export type Opener = (bin: string, args: string[]) => Promise<void>;

export const runCmd: Runner = (bin, args, env, timeoutMs) => new Promise((done) => {
  let l;
  try { l = resolveLaunch(bin, args); } catch { return done({ code: -1, out: "" }); }
  const p = spawn(l.cmd, l.args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...(l.verbatim ? { windowsVerbatimArguments: true } : {}) });
  let out = "";
  const keep = (b: Buffer) => { out = (out + b.toString("utf8")).slice(-4000); };
  p.stdout?.on("data", keep); p.stderr?.on("data", keep);
  const timer = setTimeout(() => p.kill(), timeoutMs);
  p.on("error", () => { clearTimeout(timer); done({ code: -1, out }); });
  p.on("close", (code) => { clearTimeout(timer); done({ code: code ?? -1, out }); });
});

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** 터미널이 열 스크립트: 스스로 지우고 로그인 명령을 실행한다 (따옴표로 감싸 셸이 해석하지 않게) */
export const loginScript = (dir: string, bin: string, args: string[]) => `#!/bin/sh\nrm -rf ${shq(dir)}\n${[bin, ...args].map(shq).join(" ")}\n`;

/** 새 터미널 창에서 로그인 명령을 띄운다 (맥: 터미널, 윈도우: 명령 프롬프트)
 *  맥은 .command 파일을 터미널로 연다. 다른 앱을 조종하는 권한(자동화)을 묻지 않는다 */
export const openTerminal: Opener = (bin, args) => new Promise((done, fail) => {
  let p;
  if (process.platform === "darwin") {
    const dir = mkdtempSync(join(tmpdir(), "dure-login-"));
    const file = join(dir, "login.command");
    writeFileSync(file, loginScript(dir, bin, args), { mode: 0o700 });
    p = spawn("open", ["-a", "Terminal", file], { stdio: "ignore" });
  } else if (process.platform === "win32") {
    if ([bin, ...args].some((a) => /["%^&|<>!\r\n]/.test(a))) return fail(new Error("unsafe"));
    p = spawn("cmd.exe", ["/d", "/c", "start", '""', "cmd", "/k", [bin, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")], { stdio: "ignore", windowsVerbatimArguments: true, detached: true });
  } else return fail(new Error("no-terminal"));
  p.on("error", fail); p.on("spawn", () => { p.unref(); done(); });
});

export class SetupError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

type Job = { state: "running" | "done" | "failed"; tail: string };

export class Setup {
  private jobs = new Map<string, Job>();
  private pathEnv: () => string;
  private run: Runner;
  private open: Opener;
  private platform: NodeJS.Platform;
  constructor(pathEnv: () => string, opts: { run?: Runner; open?: Opener; platform?: NodeJS.Platform } = {}) {
    this.pathEnv = pathEnv; this.run = opts.run ?? runCmd; this.open = opts.open ?? openTerminal; this.platform = opts.platform ?? process.platform;
  }
  private item(id: string): SetupItem {
    const it = SETUP.find((s) => s.id === id);
    if (!it) throw new SetupError(404, "없는 항목이에요.");
    return it;
  }
  private env(): NodeJS.ProcessEnv { return { ...process.env, PATH: this.pathEnv() }; }

  /** 화면에 보일 상태: 설치됐는지, 로그인됐는지(모르면 null), 설치 중인지 */
  async status(): Promise<unknown[]> {
    return Promise.all(SETUP.map(async (s) => {
      const path = await which(s.cmd, this.pathEnv(), this.platform);
      let loggedIn: boolean | null = null;
      if (path && s.status) loggedIn = (await this.run(path, s.status, this.env(), 15_000)).code === 0;
      const job = this.jobs.get(s.id);
      return { id: s.id, installed: !!path, loggedIn, installCmd: s.install?.(this.platform)?.show ?? null, page: s.page ?? null, login: !!s.login,
        job: job ? { state: job.state, tail: job.state === "failed" ? job.tail : "" } : null };
    }));
  }

  /** 정해 둔 공식 설치 명령을 뒤에서 실행한다. 끝났는지는 status()로 본다 */
  async install(id: string): Promise<void> {
    const it = this.item(id);
    const how = it.install?.(this.platform);
    if (!how) throw new SetupError(400, "이 도구는 두레에서 설치할 수 없어요.");
    if (this.jobs.get(id)?.state === "running") return;
    let bin = how.bin;
    if (bin === "npm") {   // 두레를 돌리는 Node의 npm을 먼저 쓴다
      const near = join(dirname(process.execPath), this.platform === "win32" ? "npm.cmd" : "npm");
      bin = existsSync(near) ? near : (await which("npm", this.pathEnv(), this.platform)) ?? "";
      if (!bin) throw new SetupError(409, "npm을 찾지 못했어요.");
    }
    const job: Job = { state: "running", tail: "" };
    this.jobs.set(id, job);
    void this.run(bin, how.args, this.env(), 10 * 60_000).then(({ code, out }) => {
      job.state = code === 0 ? "done" : "failed";
      job.tail = out.trim().split(/\r?\n/).slice(-4).join("\n");
    });
  }

  /** 로그인 창을 띄운다 */
  async login(id: string): Promise<void> {
    const it = this.item(id);
    if (!it.login) throw new SetupError(400, "이 도구는 처음 켤 때 로그인해요.");
    const path = await which(it.cmd, this.pathEnv(), this.platform);
    if (!path) throw new SetupError(409, "먼저 설치해 주세요.");
    try { await this.open(path, it.login); }
    catch { throw new SetupError(501, "로그인 창을 열지 못했어요. 터미널에서 직접 실행해 주세요."); }
  }
}
