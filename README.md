# PSM Tasks: placement tracker for the PSM team and ASEs

One app for **web and mobile**: companies, training sessions, assessments, interview rounds and results, all synced with the PSM tracker Google Sheet. It installs on phones from the browser, and can also be packaged as an **Android APK** to share with the ASE team (see *Mobile app and APK*).

## What it does

Everything happens on the **company**. Each step is a task in the owner's **My tasks**, and reminders repeat until the step is done.

1. **Add companies.** Admins and Ops click **Companies → Add companies**, then upload the **placements report (CSV / Excel .xlsx)** or paste a **Google Sheet link**.
   - **Month tabs:** each company goes to its month tab by *Requirement Communication Date* (e.g. "December"). If that tab doesn't exist yet, it is created with the same columns as the latest month tab.
   - **Already in the sheet:** companies already in that month (even typed a little differently, e.g. "SD WoT" = "SDWOT") are left unchanged.
   - **ASE:** new companies appear as cards where you pick the **ASE**. Any new company still without an ASE is listed right after the import. The Companies page also shows **"N companies have no ASE"** until each one is assigned. A company handled in an earlier month is marked **Seen before** in the import review.
   - **Sync:** companies already in the tracker sheet are synced automatically every 15 min (or with **Sync sheet**).
2. **Assigned → schedule a session.** The ASE is notified and gets a step: *"When will you take the guidance meet / mock interview?"*. They pick the type, date/time and how/where.
   - Not scheduled yet → reminders keep asking when they will take it.
   - **1 hour before** → reminder with the time and place.
   - **2 hours after** → *"Did it happen? Mark it done, or reschedule and say why."* Rescheduling always asks for a reason and tells admins and Ops.
3. **Assignment round.** The ASE or Ops uploads the assignment on the company page (**Upload assignment**): what it is, a link and/or files, the **deadline**, how often to remind (every 1–24 h), **how many students must submit**, and optionally the **responses sheet** Ops shares (e.g. Google Form responses). The sheet is counted every 15 min (one row per submission, each email once); the count can also be typed in. Reminders say *"18 of 40 submitted, 22 pending, deadline in 5 h"*. When everyone has submitted it closes by itself; at the deadline the ASE, admins and Ops get the final count. Written to the sheet's **Assessment** column.
4. **Status.** One tap: *Not yet started · Started · In progress · Process done · Hired & Closed · Rejected & Closed · Hold · Drop*. The admin or the ASE can change it. *Hired & Closed* and *Rejected & Closed* ask for the **confirmation date**, and the company then belongs to **that month only**: it moves there in the app and its full row is added to that month's sheet tab. The row in the month it came in stays as it was and the app ignores it from then on. Closing a company straight in the sheet (status + Confirmation Date) does the same at the next sync. If that month already has the same company, it stays where it is.
5. **Round-wise results.** On the company page, **Update rounds**: for each round its name, date, status (Yet to Start / In Progress / Completed), students **appeared** and **cleared**. Rejected is worked out. A blank "appeared" is estimated from the previous round's cleared count (marked *est.*). Saved to the sheet's `R{n} Name / Date / Status`, `No of R{n} Appeared` and `No of R{n} Cleared` columns. ASEs, admins and Ops can all edit. Each round can also have an interview **time** (sheet column `R{n} Time`, added when first used).
6. **Documents & RSA.** Three fields on every company: **Reference document** (link), **Drill-downs** (link to the questions asked) and **RSA** (short PSM remarks). When the status becomes *Process done*, *Hired & Closed* or *Rejected & Closed*, the ASE is reminded until the RSA is saved.
7. **Repeat companies and previous questions.** When a company comes back (same name in an earlier month, or in the drill-down history sheets set in *Settings → Drill-down history*), its ASE gets a **"Already hired from us" / "Repeat company"** alert. The company list shows a badge, and the company page shows the earlier records with the **questions asked**, drill-down and reference links, and **Download questions (Word)**. Google Docs / Sheets drill-down links also get a *download as PDF / Excel* link. Linked history sheets must be shared with the service account (Viewer); every tab is read and any column named "...question..." is treated as questions.
7b. **Question bank and reference documents.** *Settings → Question bank* points at the drill-down sheet with one row per question asked (Company Name, Question, Primary Skill, Topic, Round Category, Interview Round Date...). It is read once a day; candidate columns in it (name, phone, resume, recordings) are never read. Companies are matched by name, so the company page shows e.g. *"183 questions asked in 3 interviews"* with the skills, a **Word download** grouped by technology, and **Generate reference document**: pick the questions (grouped by technology, filter by role, add your own, add technologies with no questions), then a **Notion page** is written in 2 to 4 minutes: the questions asked, then **one section per technology** (HTML, CSS, JavaScript, React...) with one toggle per topic. The link is saved as the company's Reference Document and the ASE is notified. Generation uses the prompts of the earlier reference tool (`ReferencesDoc/`), changed so topics are picked per technology and never mixed.
7c. **Day updates.** Each running company (Started, In progress, Process done) gets a short update every day: which round happened, how many appeared and cleared, what is next. Add it on the company page or the **Day updates** page the same way as a round (round, status, appeared, cleared, plus an optional note): the numbers are saved on the company's rounds too, and saving rounds adds an update automatically. Updates are written to the tracker's `Day_updates` tab (Date, Company, Round, Update), and rows typed there show in the app. At 4, 5 and 6 pm ASEs are reminded about running companies with no update yet that day; admins see all updates and who is still missing.
7d. **Closing a company.** *Hired & Closed* and *Rejected & Closed* ask for the **confirmation date** (sheet column `Confirmation Date`).
7e. **Months follow the sheet tab**: a company in the November tab counts in November (the requirement date only picks the year).
7f. **KPIs** page, month-wise (range From / To, filter by status): KPI 1 placements (counted in the month of the confirmation date) and positions with process conducted (openings of companies Hired & Closed or Rejected & Closed), KPI 2 % positions closed (placements / openings of those same closed companies), KPI 3 % hired companies, KPI 4 profiles to hired % (needs **Profiles shared** on each company), admin-entered projections (internal / external), counts by status, and a round-wise table per company (cleared / rejected for Resume, Assessment, Assignment, GD, TR1, TR2, Manager, HR). ASEs see their own companies, or the team's totals. **Analytics** shows the monthly summary tables: companies and openings for Hired/Rejected and Closed vs the rest (exclusively for INT OFF, relevant / irrelevant positions, set on each company page) and companies / openings by status with students placed.
7g. **IRP students.** The combined list of the IRP sheet (*Settings → IRP students*) is read every hour: student, mentor, batch and mock interview levels. Each student is linked to the ASE / mentor named in "Mentors Assigned" (close spellings match; admins and Ops can pick the person for an unknown name). ASEs and mentors see their own students, admins and Ops everyone. Per student: **checklist** (resume, projects by type, GitHub, LinkedIn: status, remarks, link), **companies applied** (from the company list or typed in) with status, round, concepts and remarks, **ready for** each stack next to the mock level, **lacking in**, remarks and a history of updates. **Daily follow-up:** every contact is logged (*Log interaction*: call, meet, in person, message, with remarks) with the server's date and time; students are followed up until they are marked **Placed** (company, date). The *Daily follow-up* view shows, for any day, how many students each ASE / mentor interacted with, at what time, and who was not contacted. Students can be marked **Inactive** in classes with a reason, and **Actively applying** / **Not applying** to companies (from the list or the student page). The batch dropdown (morning / afternoon, from the *IRP SLOT* column) filters the list, the daily follow-up and all the counts. The **Analytics** view counts ready students per stack, rejections by round and concept, the checklist, and progress per ASE / mentor. The company page lists the IRP students who applied there; its ASE can add and update them. This tracking is kept in the app, the IRP sheet is never changed.
8. **Interviews.** Admins and **Ops** post every interview update from the company side on the **Interviews** page (company, round, date, time); ASEs can too, from their company page. On save the company's ASE is alerted **right away**: in the app, by push, by **email with a calendar invite** ("Add to calendar"), and on **Slack / Google Chat**. Then: their list **the evening before** (18:00) and **on the morning** (08:30), and a reminder **60 min before** a timed interview. Interviews also go to a shared **Google Calendar**, and today's / tomorrow's list can be shared to **WhatsApp**.
9. **Analytics.** Round-wise funnel (appeared / cleared / rejected), company outcomes and **training given** per ASE (sessions, students attended, hours, from the "mark session done" form), filtered by month and ASE.
10. **KPIs** (Home), per month, by requirement date: companies, **positions closed** (Hired & Closed), **openings closed** (placed / openings) and **% of monthly target**. Set each ASE's target in **Team → Edit**.

Normal tasks still work as before. Admins / Ops create them (or they come from *Settings → Auto-created tasks*). The owner submits proof, and the person who created the task (else an admin) approves or sends back.

### Two-way sync with the Google Sheet

- **Sheet → app:** every sync reads the tabs in *Settings → Tabs to read*, plus any month tab that still has active companies.
- **App → sheet:** status, numbers (openings / applied / placed), Training status, Assessment, Drill-downs / RSA and owner (ASE) changes are written to the company's row. New companies are added to the tab of their **requirement month** (e.g. `December`); the tab is created, with the same header row, if it does not exist. A column that is missing is added at the end.
- Writing needs a **service account with Editor access** (see below). Until that is set up, changes are kept in the app (a yellow note shows how many are waiting). They are written as soon as access works, and a sync never overwrites them in the meantime.

Notifications go **in-app** (bell + popup with a sound the admin chooses in *Settings → Notification sound*), as **push** (phone/desktop), and by **email** if SMTP is configured. Reminders are held during quiet hours (default 21:00–08:00 IST).

### Roles

| Role | Can do |
|---|---|
| **Admin** | Everything: settings, sheet config, task templates, the team (users), every company |
| **Ops team** | Every company: interview updates, assignments and submission counts, rounds, status, import and assign companies, create and review tasks. No settings or user changes |
| **ASE** (employee) | Only their companies: schedule sessions, add assignments, update status, numbers, rounds, interviews and remarks |
| **Mentor** | Their IRP students and the tasks assigned to them. KPIs are still to be defined |

Each ASE has a sheet name and a **monthly target** (Team → Edit). Admins and Ops hear about ASE updates (sessions, RSA, interviews they set). (Until Dec 2026 there were Manager, Mentor and TAC roles; the manager account became the Ops account. Mentor is back as a role of its own.)

## Quick start (local)

Requires **Node.js 22.13+**.

```bash
npm install
cp .env.example .env        # set SPREADSHEET_ID and ADMIN_PASSWORD
npm run build               # builds the web app
npm run seed                # optional: creates an Ops account + ASEs Vijaya / Rohit / Tejeswar with placeholder emails
npm start                   # http://localhost:3000
```

Sign in as the admin, then go to **Team** to set real emails, and click **Companies → Sync now**.

For development with hot reload: `npm run dev` → http://localhost:5173

See **DEPLOY.md** for step-by-step deployment, installing on laptops and phones, and publishing updates.

## Mobile app and APK

Both need the app **deployed on a public HTTPS address** first (see *Deploying*).

**Install from the browser (no APK, works today on any phone):**
- **Android (Chrome):** open the URL, menu, *Install app*, open it, tap **Enable** on the notification banner.
- **iPhone (iOS 16.4+, Safari):** open the URL, **Share**, **Add to Home Screen**, open it from the home screen, **Enable** notifications.

**Android APK to share with the team:**
1. Open https://www.pwabuilder.com, enter the app's HTTPS URL, choose **Package for stores → Android**.
2. Package ID e.g. `com.psm.tasks`. Download the zip: it contains the `.apk` (to share directly) and the signing key. **Keep the signing key safe**; updates must be signed with it.
3. In `.env` set `ANDROID_PACKAGE=com.psm.tasks` and `ANDROID_SHA256=<SHA-256 fingerprint from the zip's assetlinks.json>`, restart. The app then serves `/.well-known/assetlinks.json`, so the APK opens full screen without a browser bar.
4. Share the `.apk` (Drive / WhatsApp). ASEs allow "install unknown apps" once and install it. The APK always shows the live app, so new features need no new APK.

## Reference documents: AI and Notion keys

Set in `.env` (never commit it):
- `NOTION_TOKEN`, `NOTION_DATABASE_ID`: the Notion integration and the database pages are created in (title column `Name`). The database must be shared with the integration.
- AI providers, tried in this order, skipping a key that is rejected or busy: `ANTHROPIC_API_KEY` (Claude, model `ANTHROPIC_MODEL`, default `claude-opus-5-5`), `OPENAI_API_KEY`, `OPENAI_API_KEY_2`... (model `OPENAI_MODEL`, default `gpt-4.1-mini`), `MISTRAL_API_KEY` (model `MISTRAL_MODEL`, default `mistral-small-latest`).

*Settings → Question bank* shows which providers are configured and which keys were rejected.

## Interview alerts: channels

Recommended set-up: **email with calendar invites** (each ASE gets the interview straight into their own Google Calendar, free) plus **one Slack or Google Chat channel** for the team. Email needs SMTP in `.env`, e.g. a team Gmail with an app password: `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER=...`, `SMTP_PASS=<app password>`.

*Settings → Interview alerts*:
- **Slack:** create an *Incoming Webhook* for the channel and paste its URL.
- **Google Chat** (for Google Meet / Workspace teams): in the space, *Apps & integrations → Webhooks*, paste the URL.
- **Google Calendar:** create a calendar, share it with the service-account email ("Make changes to events"), paste its Calendar ID. Each interview becomes an event (1 hour from its time, or all-day); share the calendar with the ASEs.
- **WhatsApp:** the Interviews and Home pages have **Share today / Share tomorrow**, which opens WhatsApp with the list ready for the team group. Automatic WhatsApp sending needs the Meta WhatsApp Business API (paid, needs a verified business number).

## Deploying

Any host that runs Node 22+ or Docker works (Render, Railway, Fly.io, a VPS). Mount a **persistent disk** for `DATA_DIR`, which holds the database and uploaded files.

```bash
docker build -t psm-tasks .
docker run -d -p 3000:3000 -v psm-data:/data --env-file .env psm-tasks
```

Put it behind HTTPS (most hosts do this for you) and set `APP_URL` to the public URL (it is used in links inside alerts).

## Google Sheet access

- **Read-only (default):** the sheet is shared as *Anyone with the link → Viewer*. The app reads it as CSV with no credentials, and changes made in the app stay in the app.
- **Read + write (needed for two-way sync):** create a Google Cloud service account, enable the **Google Sheets API**, download its JSON key, share the sheet with the service-account email as **Editor**, and set `GOOGLE_SERVICE_ACCOUNT_FILE=./service-account.json` in `.env`. Restart the app. Waiting changes are then written within a minute.

Monthly tabs: set **Settings → Tabs to read** to `{month}, {prevMonth}` so the app follows the months without editing. A tab that does not exist yet is skipped with a note, not an error.

## Project layout

```
server/
  pipeline.js      Company workflow: statuses, assign, sessions, assessments, remarks, rounds, repeat companies
  interviews.js    Interview alerts (on change, evening / morning, before), email invites (.ics), Slack + Google Chat, Calendar
  assignments.js   Assignment submissions: target, counts, responses-sheet counting, deadline summary
  questionsDoc.js  "Download questions" Word document
  questionBank.js  Question bank: reads the per-question drill-down sheet, matches companies, summaries
  refdoc.js        Reference document generator (topics per technology, content, job progress)
  notionDoc.js     Notion page builder (heading per technology, toggle per topic)
  ai.js            AI providers: Claude, then OpenAI keys, then Mistral
  sheets.js        Sheet → app: read tabs, match owners, sync, drill-down history
  sheetWriter.js   App → sheet: queue of changes, written with the service account
  google.js        Service-account client for the Sheets API
  taskService.js   Tasks, assignees, reviewers, who can see what
  scheduler.js     Every minute: due reminders, sheet write-back, periodic sync
  notify.js        In-app + Web Push + email
  routes/          companies (incl. import & KPIs), tasks, users, misc (dashboard, notifications, settings)
client/src/
  pages/           Dashboard, Companies, CompanyDetail, Analytics, ImportCompanies, Tasks, TaskDetail, Team, Settings...
  workflow.jsx     Schedule / assessment / remarks / rounds forms (used on company and task pages)
  charts.jsx       Round funnel and bar charts
  icons.jsx        Line-icon set and brand mark
  alarm.js         Notification sounds (synthesised, chosen in Settings)
```
