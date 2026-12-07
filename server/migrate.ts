// 예전 판에서 옮겨 오기: 예전 이름으로 만든 데이터 폴더와 키 저장 이름을 새 이름(dure)으로 한 번만 옮긴다.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OLD = "agentdesk";
/** 키체인 · secret-tool에 예전에 저장한 이름 */
export const OLD_SERVICE = OLD;

/** 기본 데이터 폴더 ~/.dure. 예전 폴더만 있으면 옮기고, 저장된 대화 속 화면 부품 이름도 바꾼다 */
export function defaultDataDir(home: string): string {
  const dir = join(home, ".dure"), old = join(home, `.${OLD}`);
  if (existsSync(dir) || !existsSync(old)) return dir;
  try { renameSync(old, dir); } catch { return old; }   // 못 옮기면 예전 폴더를 그대로 쓴다
  const sessions = join(dir, "sessions");
  for (const f of existsSync(sessions) ? readdirSync(sessions) : []) {
    try {
      const p = join(sessions, f), s = readFileSync(p, "utf8");
      if (s.includes(`\`\`\`${OLD}-`)) writeFileSync(p, s.split(`\`\`\`${OLD}-`).join("```dure-"));
    } catch { /* 한 파일이 안 돼도 나머지는 옮긴다 */ }
  }
  return dir;
}
