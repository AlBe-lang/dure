# Dure installer for Windows
#
#   irm https://albe-lang.github.io/dure/install.ps1 | iex
#
# What it does:
#   1. Uses Node.js 24+ if it is already installed.
#      Otherwise it downloads the official Node.js 24 zip from nodejs.org,
#      checks its SHA-256, and unpacks it into %USERPROFILE%\.dure\node (no admin rights).
#   2. Installs Dure from npm (npm install -g dure-agents).
#   3. Adds the folders it used to your user PATH, so new windows can find them.
#   4. Starts Dure. Press Ctrl+C to stop it.
#
# It never asks for admin rights and only changes your own user account.
# Set $env:DURE_NO_START = "1" to install without starting.

function Install-Dure {
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue"   # makes downloads much faster in Windows PowerShell
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $NodeLine = 24
  $Dir = Join-Path $env:USERPROFILE ".dure\node"
  $Ko = (Get-Culture).Name -like "ko*"
  function Say($ko, $en) { if ($Ko) { Write-Host $ko } else { Write-Host $en } }
  function Fail($ko, $en) { if ($Ko) { Write-Host "X $ko" -ForegroundColor Red } else { Write-Host "X $en" -ForegroundColor Red }; throw "dure-install-failed" }
  function Major($exe) { try { [int]((& $exe -p "process.versions.node.split('.')[0]") 2>$null) } catch { 0 } }
  function Add-UserPath($p) {
    $cur = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @(); if ($cur) { $parts = $cur -split ";" | Where-Object { $_ } }
    if ($parts -notcontains $p) { [Environment]::SetEnvironmentVariable("Path", (@($p) + $parts) -join ";", "User") }
    if (($env:Path -split ";") -notcontains $p) { $env:Path = "$p;$env:Path" }
  }

  $arch = switch ($env:PROCESSOR_ARCHITECTURE) { "AMD64" { "x64" } "ARM64" { "arm64" } default { "" } }
  if (-not $arch) { Fail "이 컴퓨터 종류($env:PROCESSOR_ARCHITECTURE)는 아직 지원하지 않아요." "This CPU type ($env:PROCESSOR_ARCHITECTURE) is not supported yet." }

  Say "두레를 설치할게요." "Installing Dure."

  # 1. Node.js
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if ((Test-Path "$Dir\node.exe") -and (Major "$Dir\node.exe") -ge $NodeLine) {
    Add-UserPath $Dir
    Say "✓ 전에 받아 둔 Node.js를 써요 ($(& "$Dir\node.exe" -v))." "✓ Using the Node.js $(& "$Dir\node.exe" -v) downloaded earlier."
  } elseif ($node -and (Major $node.Source) -ge $NodeLine -and (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Say "✓ 이미 설치된 Node.js를 써요 ($(& $node.Source -v))." "✓ Using your Node.js $(& $node.Source -v)."
  } else {
    Say "Node.js ${NodeLine} 버전을 받고 있어요. 1~2분 걸려요." "Downloading Node.js ${NodeLine}. This takes a minute or two."
    $base = "https://nodejs.org/dist/latest-v$NodeLine.x"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("dure-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
      try { $sums = (Invoke-WebRequest "$base/SHASUMS256.txt" -UseBasicParsing).Content } catch { Fail "Node.js 목록을 받지 못했어요. 인터넷 연결을 확인해 주세요." "Could not reach nodejs.org. Check your internet connection." }
      if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
      $m = [regex]::Match($sums, "([0-9a-f]{64})\s+(node-v[0-9.]+-win-$arch\.zip)")
      if (-not $m.Success) { Fail "이 컴퓨터에 맞는 Node.js를 찾지 못했어요." "No Node.js build found for this computer." }
      $want = $m.Groups[1].Value; $file = $m.Groups[2].Value
      try { Invoke-WebRequest "$base/$file" -OutFile "$tmp\$file" -UseBasicParsing } catch { Fail "Node.js를 받지 못했어요." "Download failed." }
      $got = (Get-FileHash "$tmp\$file" -Algorithm SHA256).Hash.ToLower()
      if ($got -ne $want) { Fail "받은 파일이 공식 파일과 달라요. 설치를 멈췄어요." "The download does not match the official checksum. Stopped." }
      Expand-Archive "$tmp\$file" -DestinationPath "$tmp\x" -Force
      if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force }
      New-Item -ItemType Directory -Path (Split-Path $Dir) -Force | Out-Null
      Move-Item "$tmp\x\$($file -replace '\.zip$', '')" $Dir
    } finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    Add-UserPath $Dir
    Say "✓ Node.js를 .dure\node 에 넣었어요 ($(& "$Dir\node.exe" -v))." "✓ Node.js $(& "$Dir\node.exe" -v) is in .dure\node."
  }

  # 2. Dure (npm.cmd, not npm.ps1, so script policies don't get in the way)
  Say "두레를 설치하고 있어요." "Installing Dure from npm."
  & npm.cmd install -g dure-agents --no-fund --no-audit --no-update-notifier --loglevel=error
  if ($LASTEXITCODE -ne 0) { Fail "두레를 설치하지 못했어요. 위 메시지를 이슈에 올려 주세요: https://github.com/AlBe-lang/dure/issues" "Could not install Dure. Please post the message above at https://github.com/AlBe-lang/dure/issues" }

  # 3. Make sure new windows can find the dure command
  $prefix = (& npm.cmd prefix -g).Trim()
  if ($prefix) { Add-UserPath $prefix }

  Write-Host ""
  Say "✅ 설치 끝! 다음부터는 새 창에서 두레 (또는 dure)만 치면 켜져요." "✅ Done! Next time, just type dure in a new window."

  # 4. Start
  if ($env:DURE_NO_START -eq "1") { return }
  Say "지금 두레를 켤게요. 브라우저가 열려요. 끄려면 이 창에서 Ctrl+C를 누르세요." "Starting Dure now. Your browser will open. Press Ctrl+C here to stop."
  & (Join-Path $prefix "dure.cmd")
}

# Windows PowerShell may read this file with the wrong text encoding when it comes from the web,
# which breaks the Korean messages. If that happened, fetch it again and read it as UTF-8.
$probe = "두레"
if ($probe.Length -ne 2 -and -not $env:DURE_UTF8) {
  $env:DURE_UTF8 = "1"
  try {
    $bytes = (Invoke-WebRequest "https://albe-lang.github.io/dure/install.ps1" -UseBasicParsing).RawContentStream.ToArray()
    Invoke-Expression ([Text.Encoding]::UTF8.GetString($bytes))
  } finally { Remove-Item Env:DURE_UTF8 -ErrorAction SilentlyContinue }
} else {
  try { Install-Dure } catch { if ("$_" -ne "dure-install-failed") { Write-Host "X $_" -ForegroundColor Red } }
}
