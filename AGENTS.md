# Using Avenue Sync (for AI assistants)

Avenue Sync is a desktop app that holds the student's signed-in McMaster Avenue (D2L) session. You do not log in to Avenue yourself. You call the `avenue` command, or its MCP tools, and the app does the work. If the app is not running, the command starts it in the background and retries; the student never has to open it.

Workflow, cheapest first:

1. `avenue find WORDS` searches item titles across every enabled course from a 15-minute cache, so repeats are instant. Put a course first to narrow it (`avenue find "MATH 1ZA3" midterm`, or `--course math`). Each hit is `id kind module / title`. Default limit is 20; raise `--limit` only if needed.
2. `avenue read ID` returns the text of one item (PDF, Word, PowerPoint, Excel, page, announcement), downloading it first if needed. It returns 8000 characters; if it prints `continue with --offset N`, pass that to read on. Use `--max` to change the window. Read what you need, not the whole file.
3. `avenue grep WORDS` searches inside the text of files already downloaded (every word on one line). Use it to find which file mentions something, then `read` that id.
4. `avenue due [--days N]` lists deadlines; `avenue news [--since DATE]` lists announcements (read one with its id).
5. `avenue grades [COURSE]` lists every mark with points, weight and comments, and `avenue calendar [--days N]` every event, both straight from Avenue. Assignment instructions, rubrics and feedback, quiz details and the course outline are ordinary items: find them, then `read`.
6. `avenue page ADDRESS` reads any other Avenue page or link (class progress, groups, quiz results) and lists the links on it, so you can follow them. `read` lists links too. `avenue save ADDRESS` keeps what is there. Opening a feedback page marks it as read, so do that only when asked about it.
7. `avenue get ID...` downloads exactly those items and prints the saved paths. Use it when the student needs the file itself, not its text.
8. `avenue sync --wait` downloads everything new. Only when the student asks for a full copy.

Personal details are hidden before you see anything. A label such as `[Student 12]`, `[Person 4]`, `[Student number 3]` or `[Email 2]` stands for a real value, and the same label always means the same value. The student's own details read like `[Alex]` and `[Alex's student number]`. Use labels as they are, in your answers too. Do not guess who or what they stand for, do not look for the original files, and do not ask for the values: the student can see them in the app under Hidden from AI. Paths lead to copies made for you: the file itself when all of it was checked, else a redacted text copy. `[path hidden]` and files that are not shared (scans, pictures, videos, zip files) could not be checked. Tell the student the title: they can open it, or allow it under Hidden from AI. For files from elsewhere on the computer, the student can make redacted copies under Other files. Class lists are refused, and searching for a classmate finds nothing.

Rules: add `--json` only when you must parse; the default text is shorter. `--fresh` skips the cache. Do not turn on `avenue auto on` unless the student asks. Never ask for the student's password. If a command says sign-in is needed, run `avenue signin` while the student is there: it may send an approval to their phone, and it prints the number to enter. If that fails, ask them to open Avenue Sync once.

The student connects you once with the Connect button in the app. Over MCP the same operations are the tools `avenue_find`, `avenue_read`, `avenue_grep`, `avenue_page`, `avenue_save`, `avenue_due`, `avenue_grades`, `avenue_calendar`, `avenue_news`, `avenue_get`, `avenue_sync`, `avenue_courses`, `avenue_files`, `avenue_status`, `avenue_signin`, `avenue_auto` and `avenue_log`.
