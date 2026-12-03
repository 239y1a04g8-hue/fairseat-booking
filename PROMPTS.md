# AI assistance notes

This file records the AI-assisted work for the Snovasys Fresher Hiring Challenge. Review the implementation yourself and keep this log current as you use AI tools.

## 2026-12-03 — Initial build

- Asked Codex to read the challenge brief and create a working event booking app in the supplied folder.
- The first approach used PostgreSQL functions and event-row locks for inventory, with Supabase Auth and a static browser frontend.
- A database function draft briefly included an invalid placeholder body while the availability query was being composed. It was removed before delivery. The database setup has not been run against a Supabase project in this workspace, so review and validate the SQL before submitting.
- The app is not yet connected to a live database or deployed. The project was later pushed to a private GitHub repository so it stays private during the challenge window.

## 2026-12-03 — GitHub and Vercel setup

- Installed GitHub CLI, authorized it for repository access, created a private repository, and pushed the project.
- Set up the Vercel CLI, Vercel agent plugin, and authenticated MCP server. The user reported that the setup guide's documentation search and team-list checks passed.
- Deployment is waiting on the participant's Supabase project URL and public publishable key. Do not add a service-role key to the browser app.
