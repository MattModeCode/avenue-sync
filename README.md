<p align="center"><img src="assets/icon.png" width="96" alt=""></p>
<h1 align="center">Avenue Sync</h1>
<p align="center">Let Claude or ChatGPT fetch your McMaster course files from Avenue, so you never have to.</p>

<p align="center">
  <a href="../../releases/latest"><b>Download for Mac or Windows</b></a>
</p>

<p align="center"><img src="docs/window.png" width="420" alt="The Avenue Sync window"></p>

Avenue Sync is a small app that stays signed in to McMaster's Avenue to Learn (D2L Brightspace) for you. It gives AI assistants a plain command, `avenue`, to **find** a file in any of your courses and **download** just that one. Or switch on automatic sync and it keeps a full copy of every course on your computer.

## Download

| | |
|---|---|
| **Mac, Apple silicon** | `Avenue-Sync-…-mac-arm64.dmg` |
| **Mac, Intel** | `Avenue-Sync-…-mac-x64.dmg` |
| **Windows** | `Avenue-Sync-…-win-x64.exe` |

Get them from the [latest release](../../releases/latest). The apps are not signed with a paid developer certificate, so your computer will ask you to confirm the first time:

- **Mac:** open the app, then go to System Settings > Privacy & Security and press **Open Anyway**.
- **Windows:** on the blue SmartScreen screen, press **More info**, then **Run anyway**.

## Set up

1. Open Avenue Sync and enter your MacID and password. Sign-in is automatic from then on. If Microsoft asks for a code, the app tells you.
2. Under **Connect your AI**, press **Copy** next to your assistant and run or paste it once. Claude Code and Codex take it as a command in a terminal; Claude Desktop takes it in `claude_desktop_config.json`. The text already holds the exact paths, so nothing else needs installing, not even Node.
3. Optional: press **Install the avenue command** to also get `avenue` in your terminal. Any assistant that can run commands can then use `avenue help`.

Now ask it: *"Download the syllabus for DEMO 1A03."*

## The command

```bash
avenue courses                              # your active courses
avenue find "DEMO 1A03" syllabus            # search a course, no download
avenue get 100/file/10                      # download exactly that item
avenue get "DEMO 1A03" syllabus --all-matches
avenue sync --wait                          # everything new
avenue auto on                              # keep everything up to date
```

Every command takes `--json`. Exit codes: 0 done, 1 error, 2 the app is not running.

## Your data

- Your password is encrypted with your computer's keychain and is only ever typed into Microsoft's sign-in page. As with most desktop apps, other programs running as you could in principle ask the app to decrypt it.
- There are no servers. The app only talks to McMaster's Avenue and Microsoft sign-in.
- The command works through a local port that needs a secret token only your user account can read.
- Files go to `Documents/Avenue` unless you choose another folder.
- The app starts at login and lives in the menu bar or system tray, so your assistant can always reach it. Quit it from there.

## Build from source

```bash
git clone https://github.com/MattModeCode/avenue-sync && cd avenue-sync
npm ci
npm start          # run
npm test           # tests
npm run dist       # installer for this computer's OS
```

The Mac and Windows apps are built by the release workflow. Windows has been checked by CI and a smoke test only. Avenue Sync works with McMaster's Avenue only. It is not affiliated with McMaster University.

MIT licence.
