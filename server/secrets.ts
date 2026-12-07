// API 키 같은 비밀은 운영체제의 안전한 저장소에만 둔다 (설정 파일 · 화면에는 절대 쓰지 않음).
//   macOS: 키체인 (`security` 명령, 셸 없이 execFile)
//     알려진 한계: 저장하는 순간 값이 `security`의 실행 인자로 넘어가서, 그 짧은 순간 같은 사용자의
//     프로세스 목록에서 보일 수 있다. 다른 사용자는 볼 수 없다.
//   Windows: DPAPI(이 윈도우 사용자 계정으로만 풀 수 있게 암호화)로 잠근 값을 ~/.dure/secrets/ 에 둔다.
//     값은 PowerShell의 표준 입력으로만 넘긴다 (실행 인자에 남지 않음)
//   Linux: libsecret의 `secret-tool` (값은 표준 입력으로)
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { t } from "./i18n.ts";
import { OLD_SERVICE } from "./migrate.ts";

export const SERVICE = "dure";
export const SECRET_NAME = /^(apikey|msg):[A-Za-z0-9._-]{1,64}$/;   // 에이전트 API 키, 메신저 토큰·웹훅 주소

export class SecretError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function run(cmd: string, args: string[], pathEnv: string, input?: string): Promise<{ code: number; out: string }> {
  // 윈도우: PowerShell 7 창에서 두레를 켜면 PSModulePath가 7용 모듈을 가리켜, 기본 PowerShell(5.1)이 ConvertTo-SecureString을 못 불러온다. 빼고 실행한다
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: pathEnv };
  if (process.platform === "win32") for (const k of Object.keys(env)) if (k.toLowerCase() === "psmodulepath") delete env[k];
  return new Promise((done) => {
    if (input === undefined) {
      execFile(cmd, args, { env, timeout: 10_000, windowsHide: true }, (err, stdout) => {
        const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0;
        done({ code, out: String(stdout ?? "") });
      });
      return;
    }
    const p = spawn(cmd, args, { env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => p.kill(), 10_000);
    p.stdout.setEncoding("utf8"); p.stdout.on("data", (d: string) => (out += d));
    p.on("error", () => { clearTimeout(timer); done({ code: 1, out: "" }); });
    p.on("close", (code) => { clearTimeout(timer); done({ code: code ?? 1, out }); });
    p.stdin.end(input, "utf8");
  });
}

/* ---------- Windows (DPAPI) ---------- */
// 값은 base64로 주고받는다: 창 없이 돌 때 [Console] 글자 방식(Encoding)을 바꾸면 "핸들이 잘못됨"으로 실패해서
export const PS_ENCRYPT = "$ErrorActionPreference='Stop'; $v=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())); $s=ConvertTo-SecureString -String $v -AsPlainText -Force; [Console]::Out.Write((ConvertFrom-SecureString -SecureString $s))";
export const PS_DECRYPT = "$ErrorActionPreference='Stop'; $e=[Console]::In.ReadToEnd().Trim(); $s=ConvertTo-SecureString -String $e; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)))) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }";
const PS = ["-NoProfile", "-NonInteractive", "-Command"];
const secretsDir = () => process.env.DURE_SECRETS_DIR || join(homedir(), ".dure", "secrets");
export const winFile = (name: string) => join(secretsDir(), name.replace(":", "__") + ".dpapi");   // 윈도우 파일 이름엔 ':'를 못 쓴다

/* ---------- 공통 ---------- */
function check(name: string) {
  if (!["darwin", "win32", "linux"].includes(process.platform) && !process.env.DURE_FAKE_KEYCHAIN) throw new SecretError(501, t("이 컴퓨터에서는 키를 안전하게 저장할 수 없어요."));
  if (!SECRET_NAME.test(name)) throw new SecretError(400, t("허용되지 않은 이름이에요."));
}
const linuxAttrs = (name: string) => ["service", SERVICE, "account", name];

export async function setSecret(name: string, value: string, pathEnv: string): Promise<void> {
  check(name);
  if (typeof value !== "string" || !value.trim() || value.length > 4096 || /[\r\n]/.test(value)) throw new SecretError(400, t("키 값을 다시 확인해 주세요."));
  const v = value.trim();
  if (process.platform === "win32") {
    const r = await run("powershell.exe", [...PS, PS_ENCRYPT], pathEnv, Buffer.from(v, "utf8").toString("base64"));
    if (r.code !== 0 || !r.out.trim()) throw new SecretError(500, t("키를 안전하게 저장하지 못했어요."));
    await mkdir(secretsDir(), { recursive: true, mode: 0o700 });
    await writeFile(winFile(name), r.out.trim(), { mode: 0o600 });
    return;
  }
  if (process.platform === "linux") {
    const r = await run("secret-tool", ["store", "--label", `Dure ${name}`, ...linuxAttrs(name)], pathEnv, v);
    if (r.code !== 0) throw new SecretError(500, t("키를 안전하게 저장하지 못했어요. secret-tool(libsecret)이 설치돼 있는지 확인해 주세요."));
    return;
  }
  // -U: 이미 있으면 바꾼다
  const r = await run("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", name, "-w", v], pathEnv);
  if (r.code !== 0) throw new SecretError(500, t("키체인에 저장하지 못했어요. 키체인 접근을 허용했는지 확인해 주세요."));
}

export async function hasSecret(name: string, pathEnv: string): Promise<boolean> {
  check(name);
  if (process.platform === "win32") return !!(await readFile(winFile(name), "utf8").catch(() => ""));
  if (process.platform === "linux") { const r = await run("secret-tool", ["lookup", ...linuxAttrs(name)], pathEnv); return (r.code === 0 && !!r.out) || (await moveOld(name, pathEnv)) !== null; }
  return (await run("security", ["find-generic-password", "-s", SERVICE, "-a", name], pathEnv)).code === 0 || (await moveOld(name, pathEnv)) !== null;
}

/** 예전 이름으로 저장된 키가 있으면 새 이름으로 옮기고 값을 돌려준다 (윈도우는 데이터 폴더와 함께 옮겨짐) */
async function moveOld(name: string, pathEnv: string): Promise<string | null> {
  let v: string | null = null;
  if (process.platform === "linux") {
    const r = await run("secret-tool", ["lookup", "service", OLD_SERVICE, "account", name], pathEnv);
    if (r.code === 0 && r.out) v = r.out.replace(/\n$/, "");
  } else if (process.platform === "darwin") {
    const r = await run("security", ["find-generic-password", "-s", OLD_SERVICE, "-a", name, "-w"], pathEnv);
    if (r.code === 0) v = r.out.replace(/\n$/, "");
  }
  if (!v) return null;
  await setSecret(name, v, pathEnv);
  if (process.platform === "linux") await run("secret-tool", ["clear", "service", OLD_SERVICE, "account", name], pathEnv);
  else await run("security", ["delete-generic-password", "-s", OLD_SERVICE, "-a", name], pathEnv);
  return v;
}

/** 서버 안에서만 쓴다. 화면으로는 절대 보내지 않는다 */
export async function getSecret(name: string, pathEnv: string): Promise<string | null> {
  check(name);
  if (process.platform === "win32") {
    const blob = await readFile(winFile(name), "utf8").catch(() => "");
    if (!blob) return null;
    const r = await run("powershell.exe", [...PS, PS_DECRYPT], pathEnv, blob);
    return r.code === 0 && r.out.trim() ? Buffer.from(r.out.trim(), "base64").toString("utf8") : null;
  }
  if (process.platform === "linux") { const r = await run("secret-tool", ["lookup", ...linuxAttrs(name)], pathEnv); return r.code === 0 && r.out ? r.out.replace(/\n$/, "") : moveOld(name, pathEnv); }
  const r = await run("security", ["find-generic-password", "-s", SERVICE, "-a", name, "-w"], pathEnv);
  return r.code === 0 ? r.out.replace(/\n$/, "") : moveOld(name, pathEnv);
}

export async function deleteSecret(name: string, pathEnv: string): Promise<void> {
  check(name);
  if (process.platform === "win32") { await rm(winFile(name), { force: true }); return; }
  if (process.platform === "linux") {
    await run("secret-tool", ["clear", ...linuxAttrs(name)], pathEnv);
    await run("secret-tool", ["clear", "service", OLD_SERVICE, "account", name], pathEnv);   // 예전 이름으로 남은 것도 (다시 옮겨 오지 않게)
    return;
  }
  await run("security", ["delete-generic-password", "-s", SERVICE, "-a", name], pathEnv);   // 없어도 괜찮다
  await run("security", ["delete-generic-password", "-s", OLD_SERVICE, "-a", name], pathEnv);
}

/** 에이전트별 API 키를 넘기는 환경 변수 이름 */
export const API_KEY_ENV: Record<string, string> = {
  claude: "ANTHROPIC_API_KEY",
  codex: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
};
