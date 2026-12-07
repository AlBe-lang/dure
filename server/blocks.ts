// 에이전트에게 주는 지시: 공통 지시 + (설명 수준이 "글만"이 아니면) 짧은 블록 규칙.
// 모델은 짧은 JSON만 쓰고, 그림은 화면이 그린다. 규칙은 수백 토큰 이내로 유지한다.
// i18n? 에이전트에게 보내는 말 (BLOCK_RULE·buildInstructions)
export const BLOCK_RULE = [
  "사용자는 개발자가 아닐 수 있어요. 쉬운 한국어로 짧게 답하세요.",
  "단계를 보여줄 때는 이렇게 쓰세요:",
  "```dure-flow",
  '{"steps":[{"t":"할 일","s":"done"},{"t":"하는 일","s":"doing"},{"t":"남은 일","s":"todo"}]}',
  "```",
  "숫자를 비교할 때는 이렇게 쓰세요:",
  "```dure-bars",
  '{"unit":"개","items":[{"t":"항목","v":3}]}',
  "```",
  "블록에 넣은 단계·숫자는 글이나 표로 다시 쓰지 말고, 블록에 없는 것만 짧게 덧붙이세요.",
  "그 밖에는 보통 글과 표를 쓰세요. HTML 보고서는 사용자가 부탁할 때만 만드세요.",
].join("\n");

export function buildInstructions(rules: string, visual: string): string {
  const parts: string[] = [];
  if (visual !== "text") parts.push(BLOCK_RULE);
  else parts.push("사용자는 개발자가 아닐 수 있어요. 쉬운 한국어로 짧게 답하세요.");
  const r = (rules ?? "").trim();
  if (r) parts.push("사용자의 공통 지시:\n" + r.slice(0, 4000));
  return parts.join("\n\n");
}
