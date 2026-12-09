#!/usr/bin/env bash
# Dure installer for macOS (Linux: experimental)
#
#   curl -fsSL https://albe-lang.github.io/dure/install.sh | bash
#
# What it does:
#   1. Uses Node.js 24+ if it is already installed and can install global packages.
#      Otherwise it downloads the official Node.js 24 build from nodejs.org,
#      checks its SHA-256, and unpacks it into ~/.dure/node (no admin password).
#   2. Installs Dure from npm (npm install -g dure-agents).
#   3. Adds ~/.dure/node/bin to PATH in your shell profile (only if it used that Node).
#   4. Starts Dure. Press Ctrl+C to stop it.
#
# It never uses sudo and only writes inside your home folder.
# Set DURE_NO_START=1 to install without starting.

set -euo pipefail
tmp=""

main() {
  local NODE_LINE=24
  local DIR="$HOME/.dure/node"
  local KO=0
  case "${LANG:-}${LC_ALL:-}" in *ko*) KO=1 ;; esac
  say() { if [ "$KO" = 1 ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi; }
  fail() { say "❌ $1" "❌ $2" >&2; exit 1; }

  local os arch
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "맥과 리눅스에서만 쓸 수 있어요. 윈도우는 PowerShell 설치 명령을 쓰세요." "Only macOS and Linux are supported here. On Windows, use the PowerShell command." ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=x64 ;;
    *) fail "이 컴퓨터 종류($(uname -m))는 아직 지원하지 않아요." "This CPU type ($(uname -m)) is not supported yet." ;;
  esac
  command -v curl >/dev/null || fail "curl이 필요해요." "curl is required."

  say "두레를 설치할게요." "Installing Dure."

  # 1. Node.js
  local use_own=1
  if command -v node >/dev/null && command -v npm >/dev/null; then
    local major
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    local gdir; gdir="$(npm prefix -g 2>/dev/null || echo /nonexistent)"
    [ -d "$gdir/lib/node_modules" ] && gdir="$gdir/lib/node_modules"
    if [ "$major" -ge "${NODE_LINE}" ] && [ -w "$gdir" ]; then
      use_own=0
      say "✓ 이미 설치된 Node.js를 써요 ($(node -v))." "✓ Using your Node.js $(node -v)."
    fi
  fi

  if [ "$use_own" = 1 ]; then
    if [ -x "$DIR/bin/node" ] && [ "$("$DIR/bin/node" -p 'process.versions.node.split(".")[0]')" -ge "${NODE_LINE}" ]; then
      say "✓ 전에 받아 둔 Node.js를 써요 ($("$DIR/bin/node" -v))." "✓ Using the Node.js $("$DIR/bin/node" -v) downloaded earlier."
    else
      say "Node.js ${NODE_LINE} 버전을 받고 있어요. 1~2분 걸려요." "Downloading Node.js ${NODE_LINE}. This takes a minute or two."
      local base="https://nodejs.org/dist/latest-v${NODE_LINE}.x"
      tmp="$(mktemp -d)"
      trap 'rm -rf "$tmp"' EXIT
      curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || fail "Node.js 목록을 받지 못했어요. 인터넷 연결을 확인해 주세요." "Could not reach nodejs.org. Check your internet connection."
      local file
      file="$(grep -oE "node-v[0-9.]+-${os}-${arch}\.tar\.gz" "$tmp/SHASUMS256.txt" | head -n 1)"
      [ -n "$file" ] || fail "이 컴퓨터에 맞는 Node.js를 찾지 못했어요." "No Node.js build found for this computer."
      curl -fSL --progress-bar "$base/$file" -o "$tmp/$file" || fail "Node.js를 받지 못했어요." "Download failed."
      local want got
      want="$(grep " $file\$" "$tmp/SHASUMS256.txt" | cut -d ' ' -f 1)"
      if command -v shasum >/dev/null; then got="$(shasum -a 256 "$tmp/$file" | cut -d ' ' -f 1)"; else got="$(sha256sum "$tmp/$file" | cut -d ' ' -f 1)"; fi
      [ -n "$want" ] && [ "$want" = "$got" ] || fail "받은 파일이 공식 파일과 달라요. 설치를 멈췄어요." "The download does not match the official checksum. Stopped."
      mkdir -p "$tmp/x"
      tar -xzf "$tmp/$file" -C "$tmp/x"
      rm -rf "$DIR"
      mkdir -p "$(dirname "$DIR")"
      mv "$tmp/x/${file%.tar.gz}" "$DIR"
      say "✓ Node.js를 ~/.dure/node 에 넣었어요 ($("$DIR/bin/node" -v))." "✓ Node.js $("$DIR/bin/node" -v) is in ~/.dure/node."
    fi
    export PATH="$DIR/bin:$PATH"
  fi

  # 2. Dure
  say "두레를 설치하고 있어요." "Installing Dure from npm."
  npm install -g dure-agents --no-fund --no-audit --no-update-notifier --loglevel=error || fail "두레를 설치하지 못했어요. 위 메시지를 이슈에 올려 주세요: https://github.com/AlBe-lang/dure/issues" "Could not install Dure. Please post the message above at https://github.com/AlBe-lang/dure/issues"

  # 3. PATH for new terminals
  if [ "$use_own" = 1 ]; then
    local rc
    case "${SHELL:-}" in
      */zsh) rc="$HOME/.zshrc" ;;
      */bash) if [ "$os" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
      *) rc="$HOME/.profile" ;;
    esac
    if ! grep -qs '.dure/node/bin' "$rc"; then
      printf '\n# Dure (Node.js for Dure)\nexport PATH="$HOME/.dure/node/bin:$PATH"\n' >> "$rc"
      say "✓ 새 터미널에서도 쓸 수 있게 ~/${rc##*/} 에 한 줄 넣었어요." "✓ Added one line to ~/${rc##*/} so new terminals can find it."
    fi
  fi

  say "" ""
  say "✅ 설치 끝! 다음부터는 터미널에 두레 (또는 dure)만 치면 켜져요." "✅ Done! Next time, just type dure in a terminal."

  # 4. Start
  if [ "${DURE_NO_START:-}" = 1 ]; then return 0; fi
  say "지금 두레를 켤게요. 브라우저가 열려요. 끄려면 이 창에서 Ctrl+C를 누르세요." "Starting Dure now. Your browser will open. Press Ctrl+C here to stop."
  if [ -r /dev/tty ]; then exec dure </dev/tty; else exec dure; fi
}

main "$@"
