// 접속 보호: 이 컴퓨터에서, 이번에 켠 서버가 연 브라우저만 들어올 수 있게 한다.
// 1) Host 확인: 다른 주소 이름으로 들어오는 요청(DNS 리바인딩) 거절
// 2) Origin 확인: 다른 웹사이트가 내 서버에 요청을 보내지 못하게
// 3) 접속 토큰: 켤 때마다 새로 만든 값. 처음 한 번 주소로 받고, 이후엔 쿠키로 확인
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const COOKIE = "dure_token";

export function newToken(): string {
  return randomBytes(24).toString("base64url");
}

export function sameToken(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function allowedHosts(port: number): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`];
}

export function hostOk(req: IncomingMessage, port: number): boolean {
  return allowedHosts(port).includes(req.headers.host ?? "");
}

// Origin이 없으면(주소창에서 직접 연 경우 등) 통과, 있으면 우리 주소여야 한다
export function originOk(req: IncomingMessage, port: number): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  return allowedHosts(port).some((h) => origin === `http://${h}`);
}

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function tokenCookie(token: string): string {
  // HttpOnly: 화면의 스크립트가 읽지 못함 / SameSite=Strict: 다른 사이트에서 온 요청엔 안 붙음
  return `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`;
}
