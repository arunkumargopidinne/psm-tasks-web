# PSM Tasks on Vercel

The web app and the API run on Vercel. The data is kept in a private Google spreadsheet (the "data sheet"); no other
database is needed. A timer service starts the reminders and the sheet sync.

## 1. Data sheet
1. In Google Sheets, create an empty spreadsheet, for example "PSM Tasks data". Keep it private.
2. Share it with the service account (`client_email` in `service-account.json`) as **Editor**.
3. Copy its ID: the long part of the link between `/d/` and `/edit`.

Do not edit the tabs `_meta`, `_snap_a`, `_snap_b` and `_log` by hand. They hold packed data, not readable tables.
The sheet holds password hashes and the sign-in secret, so share it with no one else.

## 2. Copy the data (once)
1. Stop the app on the PC, so nothing is saved after the copy and two copies never update the tracker sheet.
2. Put `DATA_SHEET_ID` and the Google key in a local `.env` (never commit it).
3. `node --env-file=.env scripts/to-sheets.mjs "<path to app.db>"`. It refuses a sheet that already holds data unless
   `--replace` is given (then redeploy). The question bank is not copied: it is read from the question sheet.

## 3. Vercel
Import the repository. `vercel.json` has the build settings. Environment variables:

| Name | Value |
|---|---|
| `DATA_SHEET_ID` | From step 1 |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | The whole content of `service-account.json` |
| `SPREADSHEET_ID`, `SHEET_TABS`, `IRP_SHEET`, `QUESTIONS_SHEET` | As in the PC's `.env` |
| `APP_URL` | The Vercel address, e.g. `https://psm-tasks-web.vercel.app` |
| `CRON_SECRET` | A long random text |
| `SMTP_*`, `EMAIL_SKIP`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY`, `NOTION_*` | As in the PC's `.env`, if used |

Do not set `PORT`, `DATA_DIR` or `GOOGLE_SERVICE_ACCOUNT_FILE`.

## 4. Timer
Vercel's free plan runs timers once a day only. In a free service such as cron-job.org, open
`https://<address>/api/cron` every 5 minutes with the header `Authorization: Bearer <CRON_SECRET>`.

## How the data sheet works
- Each running copy of the server loads the newest snapshot (`_snap_a` or `_snap_b`, named in `_meta`) and every `_log` row
  after it into memory.
- Every save adds one row to `_log`. Before a save, and at most every 5 seconds while pages are read, a copy reads the rows
  other copies added. So a change made by one person can take up to 5 seconds to show for another.
- After 300 new rows a fresh snapshot is written. `_log` rows are kept (they are the full history).
- Google limits how often the sheet can be read and written per minute. For a team of this size that is enough; calls that
  are refused for a moment are tried again.

## Limits
- Files attached to a task: 1 MB each (they are stored in the data sheet; 20 MB on a PC).
- Background work may take 5 minutes at most (reference documents took up to 3 minutes so far).
- The free (Hobby) plan is for personal, non-commercial use.
