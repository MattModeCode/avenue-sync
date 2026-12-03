---
name: avenue-sync
description: Find and download McMaster Avenue (D2L Brightspace) course files for the student through the Avenue Sync app. Use when the student asks for a syllabus, lecture slides, an assignment or any course document from Avenue.
---

Run `avenue status` first. Then `avenue courses`, `avenue find COURSE words --json` to locate items, and `avenue get ID... --json` to download exactly those. Read the saved paths it prints. See AGENTS.md in the Avenue Sync repository for the full workflow and rules. Never ask for the student's password; if the app is not running or sign-in is needed, ask the student to open Avenue Sync.
