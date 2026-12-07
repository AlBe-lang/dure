// 작업 폴더 보기·만들기. 홈 폴더 밖은 보지도 만들지도 않는다.
// 바로가기(심볼릭 링크)로 밖을 가리키는 경우도 실제 경로(realpath)로 확인해 막는다.
import { execFile } from "node:child_process";
import { mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { t } from "./i18n.ts";

export class FolderError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function expand(p: string, home: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(home, p.slice(2));
  if (!isAbsolute(p)) throw new FolderError(400, t("폴더 경로는 ~/ 로 시작하거나 전체 경로여야 해요."));
  return resolve(p);
}

export function display(abs: string, home: string): string {
  if (abs === home) return "~";
  return abs.startsWith(home + sep) ? "~/" + abs.slice(home.length + 1).split(sep).join("/") : abs;   // 화면에는 늘 / (윈도우도)
}

async function realHome(home: string): Promise<string> { return realpath(home); }

/** 실제 경로가 홈 안이면 그 실제 경로를, 아니면 오류 */
export async function insideHome(abs: string, home: string): Promise<string> {
  const h = await realHome(home);
  let real: string;
  try { real = await realpath(abs); } catch { throw new FolderError(404, t("그 폴더를 찾을 수 없어요.")); }
  if (real !== h && !real.startsWith(h + sep)) throw new FolderError(403, t("홈 폴더 밖은 열 수 없어요."));
  return real;
}

export interface Listing { path: string; parent: string | null; dirs: { name: string; path: string }[] }

export async function listDirs(p: string, home: string): Promise<Listing> {
  const real = await insideHome(expand(p, home), home);
  const h = await realHome(home);
  const entries = await readdir(real, { withFileTypes: true }).catch(() => { throw new FolderError(403, t("이 폴더는 열어 볼 권한이 없어요.")); });
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))   // 숨김 폴더는 보여주지 않는다
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, "ko"))
    .map((name) => ({ name, path: display(join(real, name), h) }));
  return { path: display(real, h), parent: real === h ? null : display(dirname(real), h), dirs };
}

/** 새 폴더 이름: 앞뒤 공백 제거, 공백은 -, 경로·특수 문자 금지 */
export function cleanName(name: unknown): string {
  if (typeof name !== "string") throw new FolderError(400, t("폴더 이름을 적어 주세요."));
  const n = name.trim().replace(/\s+/g, "-");
  if (!n) throw new FolderError(400, t("폴더 이름을 적어 주세요."));
  if (n.length > 80) throw new FolderError(400, t("폴더 이름이 너무 길어요. 80자 안으로 줄여 주세요."));
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(n)) throw new FolderError(400, t("폴더 이름에 / \\ : * ? \" < > | 는 쓸 수 없어요."));
  if (n.startsWith(".")) throw new FolderError(400, t("점(.)으로 시작하는 이름은 쓸 수 없어요."));
  return n;
}

/** 작업 폴더 뿌리(예: ~/에이전트작업) 안에 새 폴더를 만든다. 뿌리가 없으면 함께 만든다 */
export async function createFolder(rootAbs: string, name: unknown, home: string): Promise<string> {
  const n = cleanName(name);
  const h = await realHome(home);
  const rootResolved = resolve(rootAbs);
  if (rootResolved !== resolve(home) && !rootResolved.startsWith(resolve(home) + sep)) throw new FolderError(403, t("작업 폴더는 홈 폴더 안에만 만들 수 있어요."));
  await mkdir(rootResolved, { recursive: true });
  const rootReal = await insideHome(rootResolved, home);
  const target = join(rootReal, n);
  if (basename(target) !== n) throw new FolderError(400, t("폴더 이름을 다시 확인해 주세요."));
  try { await mkdir(target); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new FolderError(409, t("\"{name}\" 폴더가 이미 있어요. 다른 이름을 쓰거나 기존 폴더 고르기를 쓰세요.", { name: n }));
    throw new FolderError(500, t("폴더를 만들지 못했어요."));
  }
  return display(target, h);
}

/* 컴퓨터의 폴더 창(맥 Finder 고르기 창, 윈도우 폴더 찾아보기)을 띄워 사용자가 직접 고르게 한다.
   창 안의 '새 폴더'로 바로 만들 수도 있다. 셸을 거치지 않고, 시작 위치는 인자로만 넘긴다.
   돌려받은 경로도 홈 안인지 다시 확인한다. 취소하면 null */
// i18n? 폴더 창 안내 글은 스크립트 안에 박혀 있어 따옴표가 깨질 수 있어 번역하지 않음
const MAC_PICK = [
  "on run argv",
  "  activate",
  '  set p to choose folder with prompt "작업할 폴더를 고르세요. 새로 만들려면 \'새 폴더\'를 누르세요." default location (POSIX file (item 1 of argv))',
  "  return POSIX path of p",
  "end run",
];
const WIN_PICK = [
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "Add-Type -AssemblyName System.Windows.Forms",
  "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$d.Description = '작업할 폴더를 고르세요. 새로 만들려면 [새 폴더 만들기]를 누르세요.'",
  "$d.ShowNewFolderButton = $true",
  "$d.SelectedPath = $env:DURE_START",
  "$top = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }",
  "if ($d.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
].join("; ");

let picking = false;
export async function pickFolder(startAbs: string, home: string, pathEnv: string, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (picking) throw new FolderError(409, t("폴더 고르기 창이 이미 열려 있어요. 그 창에서 골라 주세요."));
  if (platform !== "darwin" && platform !== "win32") throw new FolderError(501, t("이 컴퓨터에서는 폴더 창을 띄울 수 없어요. 맥이나 윈도우에서 써 주세요."));
  picking = true;   // 기다리기 전에 바로 잠근다
  try { return await runPicker(startAbs, home, pathEnv, platform); }
  finally { picking = false; }
}
async function runPicker(startAbs: string, home: string, pathEnv: string, platform: NodeJS.Platform): Promise<string | null> {
  const h = await realHome(home);
  let start = h;
  try { start = await insideHome(startAbs, home); } catch { /* 시작 위치가 없으면 홈에서 */ }
  let cmd: string, args: string[];
  const env: NodeJS.ProcessEnv = { PATH: pathEnv, HOME: home };
  if (platform === "darwin") { cmd = "osascript"; args = [...MAC_PICK.flatMap((l) => ["-e", l]), start]; }
  else { cmd = "powershell.exe"; args = ["-NoProfile", "-STA", "-NonInteractive", "-Command", WIN_PICK]; env.DURE_START = start; env.SystemRoot = process.env.SystemRoot; }
  const out = await new Promise<string | null>((ok, fail) => {
    execFile(cmd, args, { env, timeout: 10 * 60_000, windowsHide: false, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) {
        // 맥: 취소하면 -128. 시간 초과도 취소로 본다
        if (/-128/.test(String(stderr)) || (err as NodeJS.ErrnoException & { killed?: boolean }).killed) return ok(null);
        return fail(new FolderError(500, t("폴더 창을 띄우지 못했어요.")));
      }
      const p = stdout.trim().replace(/[\\/]+$/, "");
      ok(p || null);   // 윈도우: 취소하면 빈 출력
    });
  });
  if (!out) return null;
  const real = await insideHome(out, home);
  return display(real, h);
}
