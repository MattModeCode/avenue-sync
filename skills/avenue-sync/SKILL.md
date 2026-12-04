---
name: avenue-sync
description: Find and download McMaster Avenue (D2L Brightspace) course files for the student through the Avenue Sync app. Use when the student asks for a syllabus, lecture slides, an assignment or any course document from Avenue.
---

Find, read and download McMaster Avenue course material with the `avenue` command (or its MCP tools). The app starts itself in the background if it is not running.

- `avenue find WORDS` searches titles across every course (add a course like "MATH 1ZA3" first to narrow it). It prints one `id kind module / title` line per hit.
- `avenue read ID` returns the text of that item (PDF, Word, PowerPoint, Excel, page or announcement), 8000 characters at a time; pass the `--offset` it prints to continue. Prefer this to downloading when you only need the content.
- `avenue grep WORDS` searches inside files already downloaded. `avenue due` lists deadlines and `avenue news` lists announcements.
- `avenue get ID...` downloads exactly those items and prints where they were saved, for files you need to open yourself.

See AGENTS.md in the Avenue Sync repository for the full workflow. Never ask for the student's password; if sign-in is needed, ask the student to open Avenue Sync once.
