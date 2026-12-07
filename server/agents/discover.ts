// 설치된 에이전트 찾기: PATH에서 실행 파일을 찾고, 있으면 `--version`으로 버전을 읽는다.
// 셸을 거치지 않고(execFile) 실행하고, 5초 안에 답이 없으면 버전 없이 넘어간다.
import { execFile } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { join } from "node:path";
import { candidates, pathDelimiter, resolveLaunch } from "../proc.ts";

export interface Found { installed: boolean; path: string | null; version: string | null }

export async function which(cmd: string, pathEnv: string, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  for (const dir of pathEnv.split(pathDelimiter(platform))) {
    if (!dir) continue;
    for (const name of candidates(cmd, platform)) {   // 윈도우: claude.exe · claude.cmd …
      const p = join(dir, name);
      try {
        await access(p, platform === "win32" ? constants.F_OK : constants.X_OK);
        if ((await stat(p)).isFile()) return p;
      } catch { /* 이 폴더엔 없음 */ }
    }
  }
  return null;
}

export function parseVersion(out: string): string | null {
  const m = out.match(/\d+\.\d+(?:\.\d+)?/);
  return m ? m[0] : null;
}

export function readVersion(path: string, pathEnv: string, timeoutMs = 5000): Promise<string | null> {
  return new Promise((done) => {
    let l;
    try { l = resolveLaunch(path, ["--version"]); } catch { return done(null); }
    execFile(l.cmd, l.args, { timeout: timeoutMs, env: { ...process.env, PATH: pathEnv }, maxBuffer: 64 * 1024, windowsHide: true, ...(l.verbatim ? { windowsVerbatimArguments: true } : {}) },
      (err, stdout, stderr) => done(err && !stdout ? null : parseVersion(`${stdout}\n${stderr}`)));
  });
}

export async function discover(cmds: string[], pathEnv: string): Promise<Map<string, Found>> {
  const out = new Map<string, Found>();
  await Promise.all(cmds.map(async (cmd) => {
    const path = await which(cmd, pathEnv);
    out.set(cmd, { installed: !!path, path, version: path ? await readVersion(path, pathEnv) : null });
  }));
  return out;
}
