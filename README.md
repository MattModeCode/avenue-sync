<div align="center">
  <img src="assets/icon.png" width="96" alt="">
  <h1>Avenue Sync</h1>
  <p>Download, search and organise McMaster Avenue to Learn course materials on Mac and Windows.</p>
  <p>
    <a href="https://github.com/MattModeCode/avenue-sync/actions/workflows/ci.yml"><img alt="Build and test status" src="https://github.com/MattModeCode/avenue-sync/actions/workflows/ci.yml/badge.svg?branch=main"></a>
    <a href="https://github.com/MattModeCode/avenue-sync/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/MattModeCode/avenue-sync"></a>
    <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-blue"></a>
  </p>
  <p>
    <a href="https://github.com/MattModeCode/avenue-sync/releases/latest">Download</a> ·
    <a href="#get-started">Get started</a> ·
    <a href="#connect-an-assistant">Assistant setup</a> ·
    <a href="#terminal">CLI</a> ·
    <a href="#files-and-privacy">Privacy</a> ·
    <a href="#build-from-source">Build from source</a>
  </p>
</div>

![Avenue Sync checking five courses, downloading new items and switching to the night theme](docs/sync.gif)

*The desktop app with sample courses and simulated sync progress.*

McMaster Hub is retired. [Return to Avenue Sync](docs/transition.md) if you used the preview.

## Get started

[Download the latest release](https://github.com/MattModeCode/avenue-sync/releases/latest). Choose the installer that matches your computer.

| Mac (Apple silicon) | Mac (Intel) | Windows (64-bit) |
| --- | --- | --- |
| `…-mac-arm64.dmg` | `…-mac-x64.dmg` | `…-win-x64.exe` |

On a Mac, move Avenue Sync to Applications before connecting an assistant.

The builds lack a paid developer signature. On first launch, macOS may ask for approval in System Settings → Privacy & Security. Windows SmartScreen may show a warning. Only proceed if you trust the download.

1. **Sign in** with your MacID and password. Approve the Microsoft prompt if requested. Use **Open sign-in window** to enter a code.
2. In **Overview**, **refresh the course list** and switch off any courses you want to exclude. In **Sync settings**, choose a destination and the types of content to save.
3. **Choose Sync now** to download the selected material. **Open folder** takes you to the local files, initially in `Documents/Avenue`. You can also fetch individual files through an assistant.

Automatic sync is off by default. Enabling it starts a download immediately. After a silent launch at login, open the app again or choose **Settings** from the macOS menu bar or Windows system tray.

## What it covers

| On Avenue | What you get |
| --- | --- |
| Content | Files, pages, links and recorded videos, in their module folders |
| Grades | One page per course with every item, mark, weight and comment |
| Assignments | Instructions, rubric, score, feedback and your submitted files |
| Quizzes, surveys, checklists | Details and dates (the app never opens an attempt) |
| Announcements, discussions, calendar | Posts and their attachments, plus every event |
| Course overview | The introduction and an outline of everything in Content, with links |

These pages update in place when something changes on Avenue. Any other Avenue page, such as class progress or your groups, can be read or saved by its address with `avenue page` and `avenue save`. A tool your instructor has switched off stays closed, and **Activity** names it.

Videos can be large. Switch off **Videos** under **Sync settings** to leave them out.

<details>
<summary>Explore the desktop app</summary>

<table>
  <tr>
    <td width="50%"><img src="docs/overview.png" alt="Light overview showing file counts, sizes and per-course switches"><br><b>Overview</b> · Search courses and choose what to sync.</td>
    <td width="50%"><img src="docs/night-view.png" alt="Dark overview with the moonlit campus"><br><b>Appearance</b> · Use daylight, night or your system theme.</td>
  </tr>
  <tr>
    <td><img src="docs/assistants.png" alt="Connection settings for Codex, Claude Code and Claude Desktop"><br><b>AI connections</b> · Register a local MCP server.</td>
    <td><img src="docs/settings.png" alt="Automatic sync schedule, destination and selected content types"><br><b>Sync settings</b> · Mirror modules or sort files by type.</td>
  </tr>
</table>

</details>

## Connect an assistant

Avenue Sync includes an optional local Model Context Protocol (MCP) server. You can sync courses without connecting a client.

Open **AI connections** and choose **Connect** beside Codex, Claude Code or Claude Desktop. Restart the client or start a new session, then try this request.

> Check Avenue Sync’s status. Find the calculus syllabus and tell me how much the midterm is worth. Read only that file.

**Configured** means the app found the expected registration. A successful `avenue_status` call confirms the connection. If setup fails, use the command or configuration shown under the client. **Other MCP clients** has a copyable stdio configuration. Merge its `avenue` entry into your existing servers.

<details>
<summary>Available MCP tools</summary>

| Task | Tools |
| --- | --- |
| Check sign-in, courses and recent activity | `avenue_status`, `avenue_signin`, `avenue_courses`, `avenue_log` |
| Search titles, read an item or search local text | `avenue_find`, `avenue_read`, `avenue_grep` |
| Check grades, deadlines, events and announcements | `avenue_grades`, `avenue_due`, `avenue_calendar`, `avenue_news` |
| Read or save any Avenue page by its address | `avenue_page`, `avenue_save` |
| Download selected items or list saved files | `avenue_get`, `avenue_files` |
| Start a sync or change the background schedule | `avenue_sync`, `avenue_auto` |

</details>

Course switches control default searches and syncs. Asking for a specific course or item can still retrieve it. A connected assistant can access course material, download files and turn on automatic sync. Only connect clients you trust.

### Hidden from AI

Personal details are taken out on your computer before an assistant gets anything through Avenue Sync. No AI model or outside service does the checking: it is a set of fixed rules plus the class lists of your own courses. The rules are a separate tool, [fippa-redact](https://github.com/MattModeCode/fippa-redact), which works on any computer without Avenue Sync.

| Hidden | What the assistant sees |
| --- | --- |
| Your name, student number, MacID and email | `[Alex]`, `[Alex's student number]`, … |
| Names, student numbers, MacIDs and emails of other students | `[Student 12]`, `[Student number 3]`, … |
| Names on no class list, in student work and in courses whose class list is closed | `[Person 4]` |
| Phone numbers, home addresses, birth dates, SINs, health and payment card numbers | `[Phone 1]`, `[Address 1]`, … |
| Passwords and passcodes, including those in meeting links | `[Password 1]` |

- **It covers every answer.** Files, pages, grades, comments, announcements, the calendar, titles, file names, links and error messages all go through the same check. Searching for a classmate's name finds nothing. Class lists are refused.
- **What your files say never changes.** Assistants only get copies, in a folder of their own, and are never told where your downloads are. When a file holds personal details, or a part of it could not be checked, the copy is plain text with labels in it.
- **You can see what was hidden.** Open **Hidden from AI** for each document and the value behind every label. There you can also mark a value as not personal, or share a file as is. Assistants have no way to open this page.
- **If it cannot check, it does not share.** Without the class lists, nothing is answered. Scans, pictures, videos, zip files and other types it cannot read stay on your computer until you allow them, one by one, under **Hidden from AI**.
- **It works on your other files too.** Under **Other files**, choose files or a whole folder. You get redacted text copies beside them, ready to give to any assistant, and the originals stay as they were.

A classmate's first name on its own is hidden too, unless people read it as an everyday word, such as Will, Mark or Grace. Instructors and teaching assistants stay visible in the courses they teach, and grades stay visible without a name. What counts as personal follows Ontario's [FIPPA](https://www.ontario.ca/laws/statute/90f31) and McMaster's [Data and Information Classification Policy](https://secretariat.mcmaster.ca/app/uploads/Data-and-Information-Classification-Policy.pdf).

#### Lock the originals

An assistant such as Claude Code or Codex can also open files on your computer by itself. **Lock files**, under **Hidden from AI**, covers that. Each download with personal details, or that could not be checked, is encrypted where it is: `Lab groups.pdf` becomes `Lab groups.pdf.locked`, and `Lab groups (redacted).txt` appears beside it with labels in place of the details. A file that could not be checked, such as a zip or a video, gets no copy. Everything else in the folder stays as it is. That includes a teacher's file where the only match is a first name on its own, since it is usually someone in an exercise; a copy from Avenue Sync still hides it.

- **You still open them.** Double-click a locked file and choose **Open** to see it as it always looked, or **Unlock** to put the ordinary file back. The question is there because any program can ask your computer to open a file, but only you can answer. On Windows, use **Open original** in the app if a double-click does nothing.
- **New downloads need nothing from you.** They wait in a private folder while the rules check them, and reach your download folder readable or locked.
- **Save the recovery code.** The key is guarded by this computer's keychain and is kept when you sign out. The code, shown only in the window, opens your files on another computer.
- **Unlock everything** puts every file back, byte for byte, and turns locking off. The app removes an original only after the locked file was opened again and matched it.

Locking is off until you turn it on, in the window or with `avenue lock`. Only the window can unlock.

Know the limits. Text inside pictures is not read, so a document that is shared with its pictures can show a name in one. A nickname or an unusual name on no class list can be missed. Without locking, an assistant that can open files on your computer can open your whole download folder. With it, these stay readable: a locked file while you have it open, the names of files, your own notes and copies you made elsewhere, and older versions in backups or a Git history.

## Terminal

Choose **Install** under **AI connections** to add the optional `avenue` command. Open a new terminal and run `avenue help`. Use an ID returned by `find` in place of the sample below.

```sh
avenue status
avenue find "MATH 1ZA3" syllabus
avenue read 100/file/10
avenue get 100/file/10
avenue grep midterm
avenue due --days 7
avenue grades "MATH 1ZA3"
avenue calendar --days 7
avenue page "/d2l/home"
avenue news --fresh
avenue sync --course "MATH 1ZA3" --wait
```

Title searches use a 15-minute cache. Add `--fresh` for a new lookup or `--json` for structured output. Long reads give you an offset for the next page. Run `avenue mcp` to serve tools over standard input and output. The installed app supplies the runtime.

## Files and privacy

- The desktop app holds your McMaster session and saves the password using operating-system encryption. The command connects over loopback with a per-launch token. Other programs running under your OS account may access local data.
- Course files, the course index and extracted text stay on your computer. The extracted text is encrypted. Material returned to a connected assistant may be sent to its provider, with [personal details hidden](#hidden-from-ai). Class lists and the record of what was hidden are encrypted by the operating system. The app refuses to start with remote debugging on, so another program cannot read its window. Keep private paths, course content and logs out of public issues.
- Everything is read-only on Avenue. The app refuses addresses that start a quiz attempt, submit a form, launch an outside tool or sign you out. Opening a page or file can still count as a visit, and a feedback page is marked as read, as in a browser.
- Sync preserves existing files. It reuses matching contents and saves different versions under numbered names. Missing items can download again. After upgrading from v1.0.0, **Sync now** fetches older items once to verify them before local text search. Reading a single item verifies just that item.
- **Account → Sign out and forget account** clears the saved sign-in, index, text cache, copies for assistants, class lists, the record of what was hidden and sync preferences. Downloaded files and assistant registrations remain.

## Build from source

Use Node.js 22.12 or newer and npm. Run these commands inside the checkout you want to test.

```sh
npm ci
npm test
npm run test:electron
npm start
```

Run `npm run dist` to build installers for the host platform. The [release workflow](.github/workflows/release.yml) checks the packaged app, MCP bridge and document extraction before uploading installers. See the [audit notes](docs/audit.md) for test coverage and remaining limits.

[MIT licence](LICENSE) · Independent project for McMaster Avenue to Learn (D2L Brightspace). Unaffiliated with McMaster University.
