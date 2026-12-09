#!/usr/bin/env node
// 두레 시작점: 서버를 켜고 브라우저를 연다.
// 사용: node bin/dure.ts [--port 8795] [--no-open]
//   시험용: [--home <폴더>] 홈 폴더 대신 쓸 곳 (작업 폴더·설정이 여기에 생김)
import { spawn } from "node:child_process";
import { newToken } from "../server/auth.ts";
import { startServer, VERSION, WEB_DIR } from "../server/main.ts";
import { t } from "../server/i18n.ts";

const args = process.argv.slice(2);
const portArg = args.indexOf("--port");
const port = portArg >= 0 ? Number(args[portArg + 1]) : 8795;
const open = !args.includes("--no-open");
const homeArg = args.indexOf("--home");
const homeDir = homeArg >= 0 ? args[homeArg + 1] : undefined;

if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error(t("Node 24 이상이 필요해요. 지금은 {version}예요.", { version: process.versions.node }));
  process.exit(1);
}

try {
  const run = await startServer({ port, token: newToken(), webDir: WEB_DIR, homeDir });
  if (homeDir) console.log(t("  (시험용 홈 폴더: {dir})", { dir: homeDir }));
  console.log(t("두레가 켜졌어요 (v{version}).", { version: VERSION }));
  console.log(t("  주소: {url}", { url: run.url }));
  console.log(t("  끄려면 이 창에서 Ctrl+C를 누르세요."));
  if (open) {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const cmdArgs = process.platform === "win32" ? ["/c", "start", "", run.url] : [run.url];
    spawn(cmd, cmdArgs, { stdio: "ignore", detached: true }).unref();
  }
  const stop = () => { run.close().then(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  if (err.code === "EADDRINUSE") console.error(t("{port}번 포트를 이미 다른 프로그램이 쓰고 있어요. --port 로 다른 번호를 주세요.", { port }));
  else console.error(t("켜지 못했어요:"), err.message);
  process.exit(1);
}
