// 편집기로 열기: 이 컴퓨터의 VS Code · Cursor를 찾고, 대화 폴더나 그 안의 파일을 연다.
// - 명령(code · cursor)을 PATH에서 찾고, 맥은 명령이 없어도 /Applications의 앱을 찾는다
// - 셸 없이 실행한다 (윈도우 .cmd는 proc.ts 규칙)
// - 열 수 있는 곳은 홈 폴더 안의 있는 폴더와 그 안의 파일뿐
import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { basename, isAbsolute, join, sep } from "node:path";
import { homedir } from "node:os";
import { which } from "./agents/discover.ts";
import { spawnAgent } from "./proc.ts";
import { expand, FolderError, insideHome } from "./folders.ts";
import { t } from "./i18n.ts";

export interface EditorDef { id: string; name: string; cmd: string; apps: string[] }
export const EDITORS: EditorDef[] = [
  { id: "vscode", name: "VS Code", cmd: "code", apps: ["Visual Studio Code.app"] },
  { id: "cursor", name: "Cursor", cmd: "cursor", apps: ["Cursor.app", "Grok Build.app"] },   // Grok Build = 이름이 바뀐 Cursor (같은 앱 식별자)
];

export interface FoundEditor { id: string; name: string; cli: string | null; app: string | null }

export const defaultAppDirs = (home = homedir()) => (process.platform === "darwin" ? ["/Applications", join(home, "Applications")] : []);

async function isDir(p: string) { try { return (await stat(p)).isDirectory(); } catch { return false; } }

/** 찾은 편집기 (VS Code가 먼저) */
export async function findEditors(pathEnv: string, appDirs: string[]): Promise<FoundEditor[]> {
  const out: FoundEditor[] = [];
  for (const e of EDITORS) {
    const cli = await which(e.cmd, pathEnv);
    let app: string | null = null;
    find: for (const d of appDirs) for (const a of e.apps) if (await isDir(join(d, a))) { app = join(d, a); break find; }
    if (cli || app) out.push({ id: e.id, name: e.name, cli, app });
  }
  return out;
}

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".venv", "__pycache__"]);
/** 이름이 같은 파일을 폴더 안에서 찾는다 (깊이 4, 많이 뒤지지 않음) */
async function findByName(root: string, name: string, depth = 4, budget = { n: 2000 }): Promise<string | null> {
  let list;
  try { list = await readdir(root, { withFileTypes: true }); } catch { return null; }
  for (const d of list) if (d.isFile() && d.name === name) return join(root, d.name);
  if (depth <= 0) return null;
  for (const d of list) {
    if (--budget.n < 0) return null;
    if (d.isDirectory() && !SKIP.has(d.name) && !d.name.startsWith(".")) {
      const hit = await findByName(join(root, d.name), name, depth - 1, budget);
      if (hit) return hit;
    }
  }
  return null;
}

/** 열 곳을 정한다: 폴더는 홈 안의 있는 폴더, 파일은 그 폴더 안 (실제 경로 기준) */
export async function resolveTarget(folder: unknown, file: unknown, home: string): Promise<string> {
  if (typeof folder !== "string" || !folder || folder.length > 1024) throw new FolderError(400, t("열 폴더를 알려 주세요."));
  const dir = await insideHome(expand(folder, home), home);
  if (!(await isDir(dir))) throw new FolderError(404, t("그 폴더를 찾을 수 없어요."));
  if (file === undefined || file === null || file === "") return dir;
  if (typeof file !== "string" || file.length > 512 || isAbsolute(file) || /(^|[\\/])\.\.([\\/]|$)/.test(file) || /[\0\r\n]/.test(file))
    throw new FolderError(400, t("파일 이름을 읽지 못했어요."));
  let hit: string | null = join(dir, file);
  try { if (!(await stat(hit)).isFile()) hit = null; } catch { hit = null; }
  if (!hit) hit = await findByName(dir, basename(file));
  if (!hit) throw new FolderError(404, t("{file} 파일을 찾지 못했어요.", { file: basename(file) }));
  const real = await insideHome(hit, home);
  if (real !== dir && !real.startsWith(dir + sep)) throw new FolderError(403, t("대화 폴더 밖은 열 수 없어요."));
  return real;
}

export type Launcher = (cmd: string, args: string[], pathEnv: string) => Promise<void>;

/** 실제 실행: 셸 없이, 두레와 떨어져서 */
export const launch: Launcher = (cmd, args, pathEnv) => new Promise((done, fail) => {
  if (cmd === "open") {
    execFile("open", args, { timeout: 10_000 }, (err) => (err ? fail(err) : done()));
    return;
  }
  try {
    const p = spawnAgent(cmd, args, { detached: true, stdio: "ignore", env: { ...process.env, PATH: pathEnv } });
    p.once("error", fail);
    p.once("spawn", () => { p.unref(); done(); });
  } catch (e) { fail(e); }
});

/** 편집기로 연다. 경로는 항상 절대 경로라서 "-"로 시작하는 옵션으로 읽히지 않는다 */
export async function openIn(ed: FoundEditor, target: string, pathEnv: string, run: Launcher = launch): Promise<void> {
  if (!isAbsolute(target)) throw new FolderError(400, t("파일 이름을 읽지 못했어요."));
  if (ed.cli) return run(ed.cli, [target], pathEnv);
  if (ed.app) return run("open", ["-a", ed.app, target], pathEnv);
  throw new FolderError(404, t("편집기를 찾지 못했어요."));
}
