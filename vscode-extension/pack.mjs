// .vsix 만들기 (마켓플레이스 도구 없이): vsix = zip(매니페스트 + extension/ 폴더). 사용: node vscode-extension/pack.mjs
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const here = import.meta.dirname;
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const nls = JSON.parse(readFileSync(join(here, "package.nls.json"), "utf8"));
const loc = (v) => String(v).replace(/^%(\w+)%$/, (m, k) => nls[k] ?? m);   // 마켓 설명은 기본(영어) 글
const x = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const out = join(here, `${pkg.name}-${pkg.version}.vsix`);
const work = mkdtempSync(join(tmpdir(), "dure-vsix-"));
try {
  const ext = join(work, "extension");
  mkdirSync(join(ext, "media"), { recursive: true });
  for (const f of ["package.json", "extension.js", "package.nls.json", "package.nls.ko.json", "package.nls.ja.json", "package.nls.zh-cn.json", "package.nls.zh-tw.json"]) cpSync(join(here, f), join(ext, f));
  for (const f of ["i18n.js", "panel.js", "panel.css", "activity.png", "icon.png"]) cpSync(join(here, "media", f), join(ext, "media", f));
  cpSync(join(here, "..", "LICENSE"), join(ext, "LICENSE.txt"));
  writeFileSync(join(work, "[Content_Types].xml"), `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".css" ContentType="text/css"/><Default Extension=".png" ContentType="image/png"/><Default Extension=".txt" ContentType="text/plain"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>`);
  writeFileSync(join(work, "extension.vsixmanifest"), `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${x(pkg.name)}" Version="${x(pkg.version)}" Publisher="${x(pkg.publisher)}"/>
    <DisplayName>${x(pkg.displayName)}</DisplayName>
    <Description xml:space="preserve">${x(loc(pkg.description))}</Description>
    <Categories>${x(pkg.categories.join(","))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${x(pkg.engines.vscode)}"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/></Properties>
    <License>extension/LICENSE.txt</License>
    <Icon>extension/media/icon.png</Icon>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/media/icon.png" Addressable="true"/>
  </Assets>
</PackageManifest>`);
  rmSync(out, { force: true });
  const parts = ["[Content_Types].xml", "extension.vsixmanifest", "extension"];
  if (process.platform === "win32") execFileSync("tar", ["--format", "zip", "-cf", out, ...parts], { cwd: work });   // 윈도우 10 이후 기본 tar(bsdtar)
  else execFileSync("zip", ["-q", "-X", "-r", out, ...parts], { cwd: work });
  console.log(out);
} finally { rmSync(work, { recursive: true, force: true }); }
