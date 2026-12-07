// 시험용 가짜 명령 (맥 · 리눅스 · 윈도우).
// 맥·리눅스: 셸 파일. 윈도우: npm이 만드는 것과 같은 모양의 name.cmd + name.mjs (두레는 .cmd 안의 .mjs를 찾아 Node로 바로 실행한다)
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

export const WIN = process.platform === "win32";

/** 임시 폴더 (윈도우의 짧은 이름 RUNNER~1 같은 것을 긴 이름으로) */
export const tempRoot = (prefix: string) => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));

/** 가짜 명령 폴더 + 시스템 기본 경로. 윈도우는 PowerShell 등을 찾도록 실제 PATH를 뒤에 붙인다 */
export const pathWith = (bin: string) => [bin, ...(WIN ? [process.env.PATH ?? ""] : ["/usr/bin", "/bin"])].join(delimiter);
/** 가짜 명령 없이 시스템 기본 경로만 */
export const SYS_PATH = WIN ? (process.env.PATH ?? "") : "/usr/bin:/bin";

function shim(bin: string, name: string, mjs: string) {
  writeFileSync(join(bin, `${name}.mjs`), mjs);
  writeFileSync(join(bin, `${name}.cmd`), `@"%~dp0\\node.exe" "%~dp0\\${name}.mjs" %*\r\n`);
}

export interface FakeOpts { env?: Record<string, string>; argsFile?: string }

/** script(.ts/.js)를 Node로 돌리는 가짜 명령 */
export function fakeNode(bin: string, name: string, script: string, o: FakeOpts = {}) {
  const env = o.env ?? {};
  if (WIN) {
    shim(bin, name, [
      `import { writeFileSync } from "node:fs";`,
      `Object.assign(process.env, ${JSON.stringify(env)});`,
      o.argsFile ? `writeFileSync(${JSON.stringify(o.argsFile)}, process.argv.slice(2).join(" ") + "\\n");` : "",
      `await import(${JSON.stringify(pathToFileURL(script).href)});`,
    ].join("\n"));
    return;
  }
  const p = join(bin, name);
  const exports = Object.entries(env).map(([k, v]) => `export ${k}="${v}"`).join("\n");
  writeFileSync(p, `#!/bin/sh\n${exports}\n${o.argsFile ? `echo "$@" > "${o.argsFile}"\n` : ""}exec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(p, 0o755);
}

/** 한 줄을 찍고 끝나는 가짜 명령 (버전 확인용) */
export function fakeEcho(bin: string, name: string, line: string) {
  if (WIN) { shim(bin, name, `console.log(${JSON.stringify(line)});`); return; }
  const p = join(bin, name);
  writeFileSync(p, `#!/bin/sh\necho "${line}"\n`);
  chmodSync(p, 0o755);
}

/** 가짜 명령의 실제 파일 이름 (윈도우는 .cmd) */
export const exe = (name: string) => (WIN ? `${name}.cmd` : name);
