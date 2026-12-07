// 에이전트마다 말하는 방식이 달라서, 어댑터가 모두 이 이벤트로 바꿔 화면에 보낸다.
export type Status = "idle" | "working" | "waiting" | "done" | "error";

export type AgentEvent =
  | { type: "session"; id: string }                                   // 대화 이어 가기에 쓰는 세션 id
  | { type: "you"; text: string; toGroup?: boolean; via?: "phone" | "messenger"; at?: number }       // 내가 보낸 말 (서버가 기록해 다시 붙는 화면에도 보낸다). at: 보낸 때 (보고서 링크)
  | { type: "note"; text: string }                                    // 화면에만 보이는 작은 안내 (묶음 차례·역할 바뀜 등)
  | { type: "context"; text: string }                                 // 묶음의 다른 창 소식을 같이 보냈음 (펼쳐 보기)
  | { type: "handoff"; dir: "out" | "in"; other: string; text: string } // 묶음 안 주고받기 (other = 상대 에이전트 id)
  | { type: "message-start" }                                         // 에이전트의 새 말풍선
  | { type: "text"; delta: string }                                   // 글이 조금씩 흘러옴
  | { type: "tool"; name: string; summary: string; file?: string }    // "파일 쓰는 중: a.txt" 같은 진행 표시
  | { type: "permission"; id: string; tool: string; input: Record<string, unknown>   // 내 확인이 필요함
      // 아래는 서버(세션)가 분류해서 붙인다 (permissions.ts)
      level?: "danger" | "caution" | "normal"; title?: string; plain?: string; reasons?: string[]; cmd?: string; canAlways?: boolean }
  | { type: "auto-allowed"; title: string; rule: string }             // "이 폴더에서 항상 허용"으로 자동 허용함
  | { type: "permission-done"; id: string; allow: boolean; expired?: boolean; via?: "phone" | "messenger" }   // expired: 서버가 다시 켜져서 답할 수 없게 된 질문
  | { type: "usage"; input: number; output: number; cacheWrite: number; cacheRead: number }
  | { type: "status"; status: Status; message?: string; at?: number };   // at: 서버가 기록한 때 (보고서 "걸린 시간")

export interface StartOptions {
  bin: string;            // 실행 파일의 실제 경로
  args?: string[];        // 실행 인자 (ACP: `agy acp` 처럼 에이전트마다 다름)
  displayName?: string;   // 오류 글에 쓰는 이름
  cwd: string;            // 작업 폴더 (실제 경로)
  pathEnv: string;
  permMode: "ask" | "edits" | "auto" | "plan" | "machine";
  instructions: string;   // 공통 지시 + 블록 규칙
  resumeId?: string;
  model?: string;
  env?: Record<string, string>;   // API 키 등 (키체인에서 꺼낸 것)
  unsetEnv?: string[];            // 구독 로그인일 때 지울 키 이름 (셸에 남은 API 키로 요금이 나가지 않게)
}

export interface Adapter {
  start(opts: StartOptions): void;
  send(text: string): void;
  answerPermission(id: string, allow: boolean, message?: string): void;
  stop(): Promise<void>;
  on(listener: (e: AgentEvent) => void): void;
  readonly running: boolean;
}
