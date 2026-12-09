# Installing Dure: instructions for AI assistants

> 사람에게: 이 문서는 Claude Code·Codex 같은 AI가 읽고 따라 하는 설치 안내예요. AI에게 아래 문장을 그대로 보내면 돼요.
>
> `https://github.com/AlBe-lang/dure/blob/main/AI_INSTALL.md 안내대로 두레를 설치해 줘. 로그인이나 비밀번호는 내가 직접 할게.`

You are helping a person install **Dure** (npm package `dure-agents`), a local web app for coding agents. Many users of this guide are not developers. Talk to them in their language, in plain words, and keep each message short.

## Rules

- Never ask for, read, type, or store passwords, API keys, tokens, or one-time codes. Sign-ins happen in the person's own browser.
- Do not use `sudo` or run anything as administrator. The installer does not need it.
- Before running a command, tell the person in one sentence what it does.
- Run only the commands in this guide. If something fails, stop, show the error, and ask what to do. Do not try other install methods on your own.

## Steps

### 1. Check the computer

Find out the operating system: macOS, Linux, or Windows. On Windows, use PowerShell.

### 2. Run the official installer

The installer downloads Node.js 24 into the user's own folder (`~/.dure/node`) if a recent one is missing, checks its SHA-256 checksum, and installs Dure with npm. The source is public: [install.sh](install.sh), [install.ps1](install.ps1).

Set `DURE_NO_START=1` so the installer does not start Dure inside your shell (it would keep running and block you).

macOS / Linux:

```sh
curl -fsSL https://albe-lang.github.io/dure/install.sh | DURE_NO_START=1 bash
```

Windows (PowerShell):

```powershell
$env:DURE_NO_START = "1"; irm https://albe-lang.github.io/dure/install.ps1 | iex
```

### 3. Check the result

- Success: the output ends with a line starting with `✅`.
- Failure: a line starting with `❌` (macOS / Linux) or `X` (Windows). Show that line to the person and stop.

### 4. Hand over to the person

Tell the person:

1. Open a **new** terminal window (on Windows, a new PowerShell window).
2. Type `두레` (or `dure`) and press Enter. Dure opens in the browser.
3. If no AI tool is ready yet, Dure shows a start helper that installs Claude Code or Codex and opens their sign-in window. The person signs in there by themselves.

You do not need to install or sign in to any AI tool for them.

## Uninstall

If the person asks to remove Dure:

```sh
npm uninstall -g dure-agents
```

If the installer added its own Node.js, it also lives in `~/.dure/node` (Windows: `%USERPROFILE%\.dure\node`), and a PATH line was added to the shell profile (`~/.zshrc`, `~/.bash_profile`, or `~/.profile`) or to the Windows user PATH. Ask before deleting anything: the rest of `~/.dure` holds the person's Dure settings and chat history.
