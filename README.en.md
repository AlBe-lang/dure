<p align="center">
  <img src="docs/images/logo.png" alt="Dure logo" width="112">
</p>

<h1 align="center">Dure</h1>

<p align="center">
  <b>An AI coding app for non-coders. Build websites and apps by asking AI in plain words.</b><br>
  Use Claude Code, Codex, and Gemini in a friendly screen instead of a terminal. One agent builds, another reviews, and risky actions are explained in plain language first. Free, and it runs only on your own computer.
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-6F5BC4"></a>
  <img alt="Node 24 or later" src="https://img.shields.io/badge/node-%E2%89%A5%2024-E0874A">
  <img alt="macOS · Windows" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows-3E3753">
  <img alt="Runs only on your computer" src="https://img.shields.io/badge/runs%20on-127.0.0.1-D9658F">
</p>

<p align="center">
  <a href="README.md">한국어</a> · <b>English</b>
</p>

<p align="center">
  <a href="https://albe-lang.github.io/dure/">Website</a> ·
  <a href="#new-to-this">New to this?</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-to-use">How to use</a> ·
  <a href="#supported-agents">Supported agents</a> ·
  <a href="#security">Security</a>
</p>

<p align="center">
  <img src="docs/images/demo.en.gif" alt="A tour of Dure: install and start with one command, ask two agents in a project at once, deny a risky action, and follow the Discord connection guide" width="100%">
</p>

> The screenshots show the Korean interface. The app can also be switched to English, Japanese, or Chinese in Settings.

---

## What is Dure?

Dure is for

- People who have something to build but never learned to code
- People who tried an AI coding tool and got stuck in the terminal
- Developers who want several agents side by side on one screen

**Dure** (두레) is an old Korean village custom where neighbors gathered to work each other's fields in turn. This app works the same way: several AI agents and one person share a single job, and the important decisions are always made by the person.

Using agents in a terminal often looks like this:

- Walls of text make it hard to tell what is actually happening.
- When an agent asks whether it may run a command, it is hard to judge.
- Running several agents at once means a mess of windows.
- For long tasks, you keep checking back to see whether they are done.

Dure **runs each vendor's official CLI as is** and only turns its output into a clearer screen. Your existing subscription login or API key keeps working.

## Features

### Every conversation on one screen

Each conversation runs one agent, confined to the folder you picked. The home screen shows at a glance which conversations are waiting for you and which are finished.

<img src="docs/images/home.png" alt="Home screen: projects and conversations, with items that need your confirmation marked" width="900">

### Work together as a project

Group several conversations into a project and the agents pass work to each other.

- **Maker, Reviewer:** only the maker agent edits files; the others read and review. When the maker finishes, the work moves to review automatically.
- **Together:** everyone can edit, and agents take turns so they never edit the same folder at the same time.
- **To everyone:** send one message to the whole project.
- **Handoff cards:** "Received from Codex / Sent to Claude Code" shows who handed what to whom.
- To prevent endless back-and-forth, each request has a cap on handoffs and tokens.

### Permission cards in plain language

Before an agent acts, its question is shown in plain language and sorted into danger, caution, or normal. Risky actions such as deleting, accessing files outside the folder, installing, or `git push` appear as red cards, and "Always allow" is disabled for them.

<img src="docs/images/permission.png" alt="Red permission card: May I delete 14 duplicate photos?" width="900">

### Pictures instead of paragraphs

Agents write only a short spec, and the screen draws progress steps, bar charts, tables, and the list of changed files. Short specs instead of long prose save tokens.

### Notified when it's done

When a task finishes or needs your confirmation, you get a desktop notification. If you like, you can also receive it on **Telegram, Discord, Slack, or KakaoTalk**. Messenger alerts carry only the fact that something finished, never the conversation itself.

Connect Telegram or a Discord bot and you can **reply to an alert to keep the work going**. Confirmation requests come with Allow / Deny buttons. Only your own account's replies are accepted, and risky actions can't be allowed from the messenger. **Connect step by step** in Settings → Notifications walks you through it.

### Pick up where you left off

Open conversations and project setups are saved. When you restart, conversations come back as "resting", and sending a message continues the previous conversation.

### Light and dark

A sunset glass design. Follow your system setting or choose yourself, and adjust text size and colors.

<img src="docs/images/project-dark.png" alt="Dark mode" width="900">

## New to this?

You don't need to know how to code. Follow these four steps once, and everything after that happens in your browser.

**1. Open a terminal**

- Mac: press `⌘ + Space`, type Terminal, press Enter
- Windows: open Start, type PowerShell, press Enter

Paste each command below into that window and press Enter.

**2. Install Node.js**

Download the version marked LTS (24 or later) from [nodejs.org](https://nodejs.org) and install it like any other app. Then close the terminal and open it again.

**3. Install one AI tool and sign in**

Pick the one that matches the subscription you already have.

| If you have | Install | Sign in |
|---|---|---|
| Claude Pro · Max | The one-line command in the [official guide](https://code.claude.com/docs/en/setup) | Type `claude` and follow the steps |
| ChatGPT Plus · Pro | `npm install -g @openai/codex` | Type `codex` and choose Sign in with ChatGPT |

Close the terminal and open it again afterwards. For other agents, see the [table below](#supported-agents).

**4. Install and start Dure**

```sh
npm install -g dure-agents
dure
```

When Dure opens in your browser, you're done. Next time, just type `dure`.

**If you get stuck**

- On a Mac, if you see `EACCES` or permission denied, run the same command again with `sudo ` in front and type your computer password. It is normal that the password doesn't show while you type.
- On Windows, if you see red text saying scripts cannot be run, open Command Prompt instead of PowerShell and try the same command.
- Still stuck? Post a screenshot in [Issues](https://github.com/AlBe-lang/dure/issues) and I'll help.

## Getting started

**Requirements**

- macOS or Windows. Keys and tokens are stored in the operating system's secure storage (macOS Keychain, Windows user-account encryption (DPAPI)). Linux is experimental (requires secret-tool).
- [Node.js](https://nodejs.org) 24 or later
- At least one agent CLI, installed and logged in ([see the table below](#supported-agents))

**Install and run**

```sh
npm install -g dure-agents
dure               # or 두레
```

The server starts and your browser opens `http://127.0.0.1:8795`. To stop it, press `Ctrl+C` in the terminal. Update with `npm update -g dure-agents`.

**Install from source**

```sh
git clone https://github.com/AlBe-lang/dure.git dure
cd dure
npm install
./run.sh
```

The server starts and your browser opens `http://127.0.0.1:8795`. To stop it, press `Ctrl+C` in the terminal.

**Start it anywhere with `dure`**

```sh
npm install -g .   # once, inside the downloaded folder (builds automatically)
dure               # or 두레
```

```sh
./run.sh --no-open        # show the address without opening a browser
./run.sh --port 9000      # use a different port
```

## How to use

1. Click **New chat** and choose an agent and a working folder. You can create a new folder or pick one on your computer.
2. Type what you want done in the input box. Example: "Make a menu website for a neighborhood bakery."
3. When the agent asks before doing something, click **Allow · Deny · Always allow** on the card. The reason and the actual command are under "Details".
4. Open created files straight in your editor by clicking their names in the **files changed** list.
5. To use several agents together, start with **New project**, or hold ⌘ and click conversations one after another to group them.

## Supported agents

| Agent | Connection | Login | Status |
|---|---|---|---|
| Claude Code | `stream-json` | Subscription or API key | Supported |
| Codex | `codex app-server` | Subscription or API key | Supported |
| Gemini (Antigravity) | `agy acp` | Google account | Supported |
| Gemini CLI | ACP | API key only (personal Google login not supported) | Experimental |
| Kimi CLI | ACP | See each CLI's guide | Experimental |
| OpenCode | ACP | See each CLI's guide | Experimental |
| Add your own | ACP | Command you enter | Settings → Agents |

Installed agents are detected automatically at startup. ACP agents not on the list can be added in Settings.

## Where your data lives

| What | Where |
|---|---|
| Settings | `~/.dure/settings.json` |
| Open conversations | `~/.dure/sessions/` |
| Project setups | `~/.dure/groups.json` |
| "Always allow in this folder" | `~/.dure/allow.json` (clear it in Settings) |
| API keys · messenger tokens | Only in the OS secure storage (macOS Keychain · Windows DPAPI) |

Everything stays on your computer. The only thing that leaves it is the messenger alerts you turn on.

## Security

- The server listens only on `127.0.0.1`. It creates a new access token every time it starts and rejects requests from other sites (requests with a different Host or Origin).
- API keys and messenger tokens are stored only in the OS secure storage and are never sent back to the screen or written to settings files.
- Messenger alerts go only to fixed addresses (Telegram · Discord · Slack · Kakao).
- No external CDN. All interface files ship with the app.
- Known limitation: when a key is saved, its value is passed as an argument to the `security` command, so for that brief moment it may be visible in the process list to processes of the same user. Other users cannot see it.

If you find a security issue, please report it as described in [SECURITY.md](SECURITY.md) rather than in a public issue.

## Development

```sh
npm test                      # tests
npm run typecheck             # type check
./run.sh --home /tmp/testhome # create working folders and settings here instead of your real home
```

Opening `web/index.html` as a file without the server shows the same screen with sample data.

## License

[MIT](LICENSE)

---

⭐ If Dure helps you, a star means a lot. It is a one-person project.
