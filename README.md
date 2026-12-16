<div align="center">
  <img src="assets/icon.png" alt="" width="84" height="84">
  <h1>Avenue Sync</h1>
  <p>Keep McMaster course files on your computer. Ask your assistant to find a reading, check a deadline or open a syllabus.</p>
  <p><a href="https://github.com/MattModeCode/avenue-sync/releases/latest"><b>Download for Mac or Windows</b></a> &nbsp; · &nbsp; <a href="#connect-an-assistant">Connect an assistant</a> &nbsp; · &nbsp; <a href="#build-from-source">Build from source</a></p>
</div>

![Avenue Sync checking five courses, downloading new items and switching to the night theme](docs/sync.gif)

*The desktop app with sample courses and simulated sync progress.*

## Get started

1. **Sign in once.** Open Avenue Sync, enter your MacID and password, then approve the Microsoft sign-in if prompted. Use **Open sign-in window** if you need to enter a code.
2. **Choose your courses.** On **Overview**, refresh the list and switch off any courses you want to leave out of regular syncs. Choose **Sync now** for a local copy, or fetch individual files through an assistant.
3. **Choose what stays current.** In **Sync settings**, pick a folder and content types. Automatic sync starts a download immediately when enabled. It’s off by default.

The app lives in the menu bar on macOS and the system tray on Windows. Clicking the app again opens its window, as does **Settings** there. Opening at login stays silent. **Open folder** takes you to your downloads, initially `Documents/Avenue`.

<details>
<summary>Which installer should I use?</summary>

Choose the `mac-arm64.dmg` for Apple silicon, `mac-x64.dmg` for Intel Macs or `win-x64.exe` for 64-bit Windows from [Releases](https://github.com/MattModeCode/avenue-sync/releases). Move the Mac app to Applications before connecting an assistant.

The builds lack a paid developer signature. On first launch, macOS may ask for approval in System Settings → Privacy & Security. Windows SmartScreen may show a warning. Only proceed if you trust the download.

</details>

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

## Connect an assistant

Open **AI connections** and choose **Connect** beside Codex, Claude Code or Claude Desktop. Restart the client or start a new session, then try this request.

> Check Avenue Sync’s status. Find the calculus syllabus and tell me how much the midterm is worth. Read only that file.

**Configured** means the app found the expected registration. A successful `avenue_status` call confirms the connection. If setup fails, use the command or configuration shown under the client. **Other MCP clients** has a copyable stdio configuration. Merge its `avenue` entry into your existing servers.

| Task | MCP tools |
| --- | --- |
| Check sign-in, courses and recent activity | `avenue_status`, `avenue_signin`, `avenue_courses`, `avenue_log` |
| Search titles, read an item or search local text | `avenue_find`, `avenue_read`, `avenue_grep` |
| Check grades, deadlines, events and announcements | `avenue_grades`, `avenue_due`, `avenue_calendar`, `avenue_news` |
| Read or save any Avenue page by its address | `avenue_page`, `avenue_save` |
| Download selected items or list saved files | `avenue_get`, `avenue_files` |
| Start a sync or change the background schedule | `avenue_sync`, `avenue_auto` |

Course switches control default searches and syncs. Asking for a specific course or item can still retrieve it. A connected assistant can access course material, download files and turn on automatic sync. Only connect clients you trust.

### Terminal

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
- Course files, the course index and extracted text stay on your computer. Material returned to a connected assistant may be sent to its provider. Keep private paths, course content and logs out of public issues.
- Everything is read-only on Avenue. The app refuses addresses that start a quiz attempt, submit a form, launch an outside tool or sign you out. Opening a page or file can still count as a visit, and a feedback page is marked as read, as in a browser.
- Sync preserves existing files. It reuses matching contents and saves different versions under numbered names. Missing items can download again. After upgrading from v1.0.0, **Sync now** fetches older items once to verify them before local text search. Reading a single item verifies just that item.
- **Account → Sign out and forget account** clears the saved sign-in, index, text cache and sync preferences. Downloaded files and assistant registrations remain.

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
