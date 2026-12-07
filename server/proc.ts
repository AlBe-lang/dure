// 에이전트 CLI 실행 준비 (맥 · 리눅스 · 윈도우)
// 윈도우: npm으로 설치한 CLI는 `claude.cmd` 같은 배치 파일이다. 최신 Node는 셸 없이 .cmd를 실행하지 못하게 막아서,
//   1) npm이 만든 .cmd 안에서 실제 실행할 .js를 찾아 Node로 바로 실행하고 (셸을 거치지 않음)
//   2) .exe면 그대로 실행하고
//   3) 둘 다 아니면 cmd.exe를 거치되, 셸이 해석할 수 있는 글자가 든 인자는 거부한다.
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

export interface Launch { cmd: string; args: string[]; verbatim?: boolean }

/** npm cmd-shim 안의 "%dp0%\...\cli.js" 또는 "%dp0%\...\x.exe"를 찾는다 */
export function shimTarget(shimText: string, shimPath: string): { kind: "js" | "exe"; path: string } | null {
  const at = (rel: string) => join(dirname(shimPath), ...rel.replace(/\\/g, "/").split("/"));
  // .js가 실제 프로그램. "%dp0%\node.exe"는 Node 자체라서 건너뛴다
  const js = shimText.match(/"%~?dp0%?\\([^"]+?\.(?:m?js|cjs))"/i);
  if (js) return { kind: "js", path: at(js[1]) };
  for (const m of shimText.matchAll(/"%~?dp0%?\\([^"]+?\.exe)"/gi)) if (!/(^|\\)node\.exe$/i.test(m[1])) return { kind: "exe", path: at(m[1]) };
  return null;
}

const CMD_UNSAFE = /["%^&|<>!\r\n]/;
export const quoteCmdArg = (a: string) => (/[\s]/.test(a) || a === "" ? `"${a}"` : a);

export function resolveLaunch(bin: string, args: string[], platform: NodeJS.Platform = process.platform, read: (p: string) => string = (p) => readFileSync(p, "utf8"), exists: (p: string) => boolean = existsSync): Launch {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(bin)) return { cmd: bin, args };
  try {
    const t = shimTarget(read(bin), bin);
    if (t && exists(t.path)) return t.kind === "js" ? { cmd: process.execPath, args: [t.path, ...args] } : { cmd: t.path, args };
  } catch { /* 읽지 못하면 아래로 */ }
  for (const a of [bin, ...args]) if (CMD_UNSAFE.test(a)) throw new Error(`unsafe argument for cmd.exe: ${a.slice(0, 40)}`);
  return { cmd: "cmd.exe", args: ["/d", "/s", "/c", `"${[bin, ...args].map(quoteCmdArg).join(" ")}"`], verbatim: true };
}

/** 에이전트를 띄운다 (셸 없이). 윈도우에서는 위 규칙을 따른다 */
export function spawnAgent(bin: string, args: string[], opts: SpawnOptions): ChildProcess {
  const l = resolveLaunch(bin, args);
  return spawn(l.cmd, l.args, { ...opts, windowsHide: true, ...(l.verbatim ? { windowsVerbatimArguments: true } : {}) });
}

/** 끝내기. 윈도우에서 cmd.exe를 거쳤으면 자식까지 같이 끝낸다 */
export function stopAgent(p: ChildProcess): void {
  if (process.platform === "win32" && p.pid) {
    spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => p.kill());
    return;
  }
  p.kill("SIGTERM");
}

/** PATH에서 실행 파일 후보 이름 (윈도우는 확장자를 붙여 본다) */
export function candidates(cmd: string, platform: NodeJS.Platform = process.platform, pathext = process.env.PATHEXT ?? ""): string[] {
  if (platform !== "win32") return [cmd];
  const exts = [".exe", ".cmd", ".bat", ...pathext.split(";").map((e) => e.trim().toLowerCase()).filter((e) => /^\.[a-z0-9]+$/.test(e))];
  return [...new Set(exts)].filter((e) => e !== ".ps1" && e !== ".js").map((e) => cmd + e);
}
export const pathDelimiter = (platform: NodeJS.Platform = process.platform) => (platform === "win32" ? win32.delimiter : ":");
