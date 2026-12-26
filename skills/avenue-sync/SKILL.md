---
name: avenue-sync
description: Read anything on McMaster Avenue (D2L Brightspace) for the student through the Avenue Sync app, and download it. Use when the student asks for a syllabus, slides, a lecture video, an assignment, a rubric, feedback, a grade, a deadline, an announcement or any other Avenue page.
---

Find, read and download McMaster Avenue course material with the `avenue` command (or its MCP tools). The app starts itself in the background if it is not running.

- `avenue find WORDS` searches titles across every course (add a course like "MATH 1ZA3" first to narrow it). It prints one `id kind module / title` line per hit.
- `avenue read ID` returns the text of that item (PDF, Word, PowerPoint, Excel, page or announcement), 8000 characters at a time; pass the `--offset` it prints to continue. Prefer this to downloading when you only need the content.
- `avenue grep WORDS` searches inside files already downloaded. `avenue due` lists deadlines and `avenue news` lists announcements.
- `avenue grades [COURSE]` lists every mark with its comments, and `avenue calendar` every event.
- `avenue page ADDRESS` reads any other Avenue page or link and lists the links on it. `avenue save ADDRESS` keeps it.
- `avenue get ID...` downloads exactly those items and prints where they were saved, for files you need to open yourself.

Personal details are hidden before you see anything: `[Student 12]` or `[Student number 3]` stands for a real value, always the same one, and `[Alex]` is the student. Use labels as they are. Do not guess who they stand for or open the original files to find out; the student can see them in the app under Hidden from AI. Paths lead to copies made for you. In the student's folder, a name ending in `.locked` is an encrypted original: leave it alone, and read the item with `avenue read` or the `(redacted).txt` beside it. A file that could not be checked, such as a scan or a video, is not shared until the student allows it there.

See AGENTS.md in the Avenue Sync repository for the full workflow. Never ask for the student's password; if sign-in is needed, ask the student to open Avenue Sync once.
