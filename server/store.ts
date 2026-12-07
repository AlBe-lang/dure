// ~/.dure/config.json 읽기·쓰기. 이 컴퓨터 사용자만 읽을 수 있게(0600) 저장한다.
// API 키·메신저 토큰은 여기 넣지 않는다 (키체인, M4).
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type LinkKind = "ACP" | "터미널 화면";
export interface CustomAgent { id: string; name: string; cmd: string; link: LinkKind; color: string }
export interface Config { workRoot: string; customAgents: CustomAgent[] }

export const CMD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;   // 명령 이름만 (경로·공백·특수문자 금지)

function validAgent(a: unknown): a is CustomAgent {
  const x = a as CustomAgent;
  return !!x && typeof x.id === "string" && typeof x.name === "string" && x.name.length <= 40
    && typeof x.cmd === "string" && CMD_PATTERN.test(x.cmd)
    && (x.link === "ACP" || x.link === "터미널 화면") && typeof x.color === "string" && /^#[0-9a-f]{6}$/i.test(x.color);
}

/** "이 폴더에서 항상 허용": 폴더(실제 경로) + 열쇠(예: "Bash:npm install", "Write:*") */
export interface AllowRule { id: string; folder: string; key: string; label: string; added: string }

export class Store {
  readonly dir: string;
  readonly homeDir: string;
  constructor(dir: string, homeDir: string) { this.dir = dir; this.homeDir = homeDir; }

  get file(): string { return join(this.dir, "config.json"); }
  rootName = "에이전트작업";   // 기본 작업 폴더 이름 (한국어가 아니면 "Dure", main.ts가 정함)
  defaults(): Config { return { workRoot: join(this.homeDir, this.rootName), customAgents: [] }; }

  async load(): Promise<Config> {
    const d = this.defaults();
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as Partial<Config>;
      return {
        workRoot: typeof raw.workRoot === "string" && raw.workRoot ? raw.workRoot : d.workRoot,
        customAgents: Array.isArray(raw.customAgents) ? raw.customAgents.filter(validAgent) : [],
      };
    } catch {
      return d;   // 처음 실행이거나 파일이 깨졌으면 기본값
    }
  }

  get settingsFile(): string { return join(this.dir, "settings.json"); }
  async loadSettings(): Promise<Record<string, unknown>> {
    try { const v = JSON.parse(await readFile(this.settingsFile, "utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
    catch { return {}; }
  }
  async saveSettings(v: Record<string, unknown>): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.settingsFile + ".tmp";
    await writeFile(tmp, JSON.stringify(v, null, 2), { mode: 0o600 });
    await rename(tmp, this.settingsFile);
  }

  get allowFile(): string { return join(this.dir, "allow.json"); }
  async loadAllow(): Promise<AllowRule[]> {
    try {
      const raw = JSON.parse(await readFile(this.allowFile, "utf8"));
      return Array.isArray(raw) ? raw.filter((r) => r && typeof r.id === "string" && typeof r.folder === "string" && typeof r.key === "string" && !r.key.startsWith("null")) : [];
    } catch { return []; }
  }
  async saveAllow(rules: AllowRule[]): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.allowFile + ".tmp";
    await writeFile(tmp, JSON.stringify(rules, null, 2), { mode: 0o600 });
    await rename(tmp, this.allowFile);
  }

  // 묶음 구성 (서버가 역할을 지키려고 갖는다). 검사는 groups.ts의 cleanGroups
  get groupsFile(): string { return join(this.dir, "groups.json"); }
  async loadGroups(): Promise<unknown[]> {
    try { const v = JSON.parse(await readFile(this.groupsFile, "utf8")); return Array.isArray(v) ? v : []; } catch { return []; }
  }
  async saveGroups(v: unknown[]): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.groupsFile + ".tmp";
    await writeFile(tmp, JSON.stringify(v, null, 2), { mode: 0o600 });
    await rename(tmp, this.groupsFile);
  }

  get runsFile(): string { return join(this.dir, "runs.json"); }
  async loadRuns(): Promise<Record<string, unknown>> {
    try { const v = JSON.parse(await readFile(this.runsFile, "utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
  }
  async saveRuns(v: Record<string, unknown>): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.runsFile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;   // 토큰이 늘 때마다 연달아 쓰므로 겹치지 않게
    await writeFile(tmp, JSON.stringify(v), { mode: 0o600 });
    await rename(tmp, this.runsFile);
  }

  // 창마다 대화 기록 + 다시 이어 갈 때 필요한 정보 (서버를 껐다 켜도 남는다)
  get sessionsDir(): string { return join(this.dir, "sessions"); }
  async saveSession(paneId: string, rec: unknown): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(paneId)) return;
    await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
    const f = join(this.sessionsDir, `${paneId}.json`), tmp = f + ".tmp";
    await writeFile(tmp, JSON.stringify(rec), { mode: 0o600 });
    await rename(tmp, f);
  }
  async loadSessions(): Promise<any[]> {
    let names: string[] = [];
    try { names = (await readdir(this.sessionsDir)).filter((n) => /^[A-Za-z0-9_-]{1,40}\.json$/.test(n)); } catch { return []; }
    const out: any[] = [];
    for (const n of names) {
      try { const v = JSON.parse(await readFile(join(this.sessionsDir, n), "utf8")); if (v && typeof v.paneId === "string" && `${v.paneId}.json` === n) out.push(v); } catch { /* 깨진 파일은 건너뜀 */ }
    }
    return out;
  }
  async deleteSession(paneId: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(paneId)) return;
    await rm(join(this.sessionsDir, `${paneId}.json`), { force: true });
  }

  async save(c: Config): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.file + ".tmp";
    await writeFile(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
    await rename(tmp, this.file);   // 쓰다가 꺼져도 반쯤 쓴 파일이 남지 않게
  }
}

/** 기본 작업 폴더 이름: 한국어면 "에이전트작업", 아니면 "Dure" (lang ""는 컴퓨터 언어를 따름) */
export function rootNameFor(lang: unknown, sysLocale = Intl.DateTimeFormat().resolvedOptions().locale || process.env.LANG || ""): string {
  const l = typeof lang === "string" && lang ? lang : sysLocale;
  return /^ko/i.test(l) ? "에이전트작업" : "Dure";
}
