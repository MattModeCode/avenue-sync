# Avenue Sync audit

Reviewed against [5bdb526](https://github.com/MattModeCode/avenue-sync/tree/5bdb526) on December 13, 2026. The review covered the Electron window and preload, sign-in and session lifecycle, local storage, the D2L crawler and sync planner, document extraction, CLI, MCP server, assistant setup and installer workflow.

## Findings and changes

| Area | What changed | How to check |
| --- | --- | --- |
| File integrity | A matching name could attach an unrelated local file to a course. Sync now compares SHA-256 digests, checks the destination for links, and publishes without replacing a concurrent download. | Run the sync and path tests. They cover collisions, edited files, linked folders, missing files and a changed download root. |
| Account changes | Editing a MacID could leave the previous account’s cookies and index in use. Switching accounts now requires signing out. That clears local credentials, browser data, course records and cached text while leaving downloads in place. | Sign out of a disposable test account. Check the empty account form, the course list and the original download folder. |
| Desktop state | Settings could overwrite a change made by an assistant. The renderer sends changed fields, refreshes external settings, shows progress and reports partial failures. | Toggle automatic sync in a test profile and inspect the schedule. Check activity after a failed transfer. |
| Assistant registration | Claude Code parsed the server name as an environment variable. Setup now passes the name first. Configuration checks verify the executable, script, MCP argument and Node mode. An unrelated setup failure no longer triggers removal. | Run the command-line and registration tests. Reopen the client and call `avenue_status`. |
| MCP and CLI | Unvalidated arguments could widen a sync. Tools now reject invalid inputs, ignore notifications and negotiate supported versions. The CLI honours course filters and fresh announcement lookups. Cold launches drop the inherited Node-mode flag. | Run the CLI tests, including every tool over stdio against a local test API. |
| Local boundary | IPC checks the settings window, main frame and page URL. Session checks read a bounded HTML prefix. The app reports incomplete downloads through status and waiting clients. | Run the session tests and Electron smoke test. |
| Packaging | Smoke tests now load the renderer, start the copied MCP server with the app executable, list tools and call status. Release builds also read synthetic PDF and DOCX files through the packaged worker. | Run `npm run dist` and `node scripts/check-package.cjs` on the target platform. |

## Personal details, December 25, 2026

A second review followed every way that course data can leave the app for an assistant. Each gap below was closed in 1.3.0.

| Gap | What changed |
| --- | --- |
| Files without personal details were given by their real path, next to files that have some. | Assistants get copies in a folder of their own. No answer names the download folder or the home folder. |
| Only scanned submissions were held back. Handout scans, pictures, videos and zip files were located. | Nothing that cannot be read is shared until the student allows that file. |
| An original could be passed on with a name in its notes, form fields, attachments, author, tracked changes or picture descriptions. | All of these are checked. If one holds a detail or cannot be read, the assistant gets a text copy. |
| In a course with a closed class list, names went through. | Names are looked for everywhere in such a course. |
| The text of downloaded files was kept in the clear in the app's folder. | It is encrypted with a key from the operating system. Without a key, nothing is kept. |
| Another program could start the app with remote debugging and read its window. | The app exits when it is asked for that. Its window cannot be captured while hidden values are on it. |
| A copy stayed after the student took back permission. | Outdated copies are removed. |

To check, run `npm test` and `npm run test:electron`. The second one asks the running app every question an assistant can, and looks for the invented personal details in each answer and each file that is handed out.

### Locked originals

Version 1.4.0 can also lock the originals, against an assistant that reads the download folder without going through the app.

| Part | How it works |
| --- | --- |
| Format | A 32-byte header, then pieces of 1 MiB sealed with AES-256-GCM. The key of each file is derived with HKDF from a 128-bit secret and 16 random bytes of its own. A file that was changed, reordered or cut short does not open. The layout is described at the top of `src/app/locker.cjs`. |
| Key | Encrypted by the system keychain, kept when the account is forgotten, and never replaced when it cannot be read. The recovery code is the secret itself with a checksum. Only the app window shows it. |
| No data loss | A locked file is written, read back from the disk and compared before the original is removed. A file that the student has changed is left alone. |
| New downloads | They are written to a private folder and checked there. If the check fails, nothing is kept and the next sync tries again. |
| Opening | The app asks the student first, because an assistant can ask the system to open a file. The readable copy is private, read-only, and removed once no program has it open, when the app quits and when it starts. |
| Local interface | `POST /lock` turns locking on. Nothing outside the window can unlock, open an original or show the code. |

To check, run `npm test`. `test/locker.test.cjs` covers damaged files, lost keys, typing mistakes and a sync with locked files. `npm run test:electron` locks an invented folder, looks for the invented details in every file, unlocks it and compares every byte.

## Upgrade behaviour

Older downloads have no stored digest. Scheduled sync leaves existing legacy files alone. A manual sync fetches the selected courses’ older items once for comparison, which can use substantial bandwidth. A single read or download verifies just the requested item. Local text search reports unverified items separately. Files that no longer match are preserved and new copies get numbered names.

## Verification and limits

- The 130-test suite of that review passed locally. Electron startup, the packaged MCP bridge and document extraction passed on Apple silicon. The interface was exercised with sample enrolments at desktop and compact widths.
- Assistant registration was checked with temporary Codex and Claude Code profiles. Claude Desktop configuration was tested with fixtures. A fresh Microsoft sign-in, a live course download and an interactive Claude Desktop session remain unverified.
- The production dependency audit reported no advisories. Updating the transitive `tar` dependency removed the high-severity build finding. The development audit still reported 11 moderate findings in the packaging tree involving `glob` and `minimatch`. The suggested forced fix downgrades the builder across a major version. Recheck the build chain before releasing.
- Windows and Intel Mac packages were not run locally. The release workflow checks the package matching the runner architecture. This review covers normal use and failure cases. It does not certify protection against another process with access to the same OS account.
