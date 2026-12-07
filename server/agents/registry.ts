// 알려진 에이전트 목록. 여기 없는 것은 사용자가 직접 추가한다 (store.customAgents).
import type { LinkKind } from "../store.ts";

export type AdapterKind = "claude" | "codex" | "acp";

export interface KnownAgent {
  id: string;
  name: string;
  cmd: string;
  link: "stream-json" | "app-server" | LinkKind;
  color: string;
  adapter: AdapterKind;
  args?: string[];   // ACP로 띄우는 인자
  note?: string;     // 설정 화면에 보일 한 줄
  apiOnly?: boolean; // API 키로만 쓸 수 있음 (구독 로그인이 안 됨)
}

export const KNOWN_AGENTS: KnownAgent[] = [
  { id: "claude",      name: "Claude Code",          cmd: "claude",   link: "stream-json", color: "#d08350", adapter: "claude" },
  { id: "codex",       name: "Codex",                cmd: "codex",    link: "app-server",  color: "#4f948c", adapter: "codex" },
  // Gemini CLI는 Google 개인 로그인을 더 받지 않아 Antigravity CLI로 연결한다
  { id: "antigravity", name: "Gemini (Antigravity)", cmd: "agy",      link: "ACP",      color: "#7b68e0", adapter: "acp", args: ["acp", "--disable-telemetry"] },
  { id: "gemini",      name: "Gemini CLI",           cmd: "gemini",   link: "ACP",      color: "#4b6fb8", adapter: "acp", args: ["--acp"], note: "Google 개인 로그인은 안 돼요. API 키로만 써요", apiOnly: true },
  // 이 맥에 없어 실제로 확인하지 못한 것: 실행 인자는 각 CLI 안내 기준
  { id: "kimi",        name: "Kimi CLI",             cmd: "kimi",     link: "ACP",      color: "#c25e86", adapter: "acp", args: ["acp"] },
  { id: "opencode",    name: "OpenCode",             cmd: "opencode", link: "ACP",      color: "#8a6d1f", adapter: "acp", args: ["acp"] },
];
