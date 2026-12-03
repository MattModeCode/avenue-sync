# Using Avenue Sync (for AI assistants)

Avenue Sync is a desktop app that holds the student's signed-in McMaster Avenue (D2L) session. You do not log in to Avenue yourself. You call the `avenue` command, or its MCP tools, and the app does the work.

Workflow:

1. `avenue status`. If the app is not running (exit code 2), ask the student to open Avenue Sync. If sign-in needs them, ask them to open the app and sign in.
2. `avenue courses` to see course codes.
3. `avenue find COURSE word word` lists matching items with ids like `100/file/10`. Nothing is downloaded.
4. `avenue get ID...` downloads exactly those items and prints where they were saved. Read the files from those paths.
5. `avenue sync --wait` downloads everything new. Only do this when the student wants a full copy.

Rules: use `--json` and parse it. Prefer `find` then `get` over `sync`. Do not turn on `avenue auto on` unless the student asks. Never ask for the student's password.

The student connects you once from the Connect your AI section of the app. If connected over MCP the same operations are the tools `avenue_courses`, `avenue_find`, `avenue_get`, `avenue_sync`, `avenue_files`, `avenue_status`, `avenue_auto` and `avenue_log`.
