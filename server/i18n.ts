// 서버가 사람에게 보이는 말을 고른 언어로 바꾼다. 한국어가 원문이자 열쇠다.
// 사전은 server/i18n/{en,ja,zh}.json (없으면 빈 사전 → 한국어 그대로).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Lang = "ko" | "en" | "ja" | "zh";
type Other = Exclude<Lang, "ko">;
const LANGS: Lang[] = ["ko", "en", "ja", "zh"];

// 소스로 켤 때는 server/i18n, 빌드해서 dist/server에서 켤 때는 ../../server/i18n
const DIR = [join(import.meta.dirname, "i18n"), join(import.meta.dirname, "..", "..", "server", "i18n")]
  .find((d) => existsSync(d)) ?? join(import.meta.dirname, "i18n");

function load(lang: Other): Record<string, string> {
  try {
    const v = JSON.parse(readFileSync(join(DIR, `${lang}.json`), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

const DICT: Record<Other, Record<string, string>> = { en: load("en"), ja: load("ja"), zh: load("zh") };

let current: Lang = "ko";
export function setServerLang(l: unknown): void { current = LANGS.includes(l as Lang) ? (l as Lang) : "ko"; }

/** 시험용: 사전에 낱말을 더한다 */
export function addServerDict(lang: Other, obj: Record<string, string>): void { Object.assign(DICT[lang], obj); }

/** 한국어 원문으로 찾고, 없으면 한국어 그대로. {name} 자리는 params로 채운다 */
export function t(ko: string, params?: Record<string, string | number>, lang: Lang = current): string {
  const s = (lang !== "ko" && DICT[lang][ko]) || ko;
  return params ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : s;
}
