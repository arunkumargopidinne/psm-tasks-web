# PSM Tasks on Vercel

The web app and the API run on Vercel. The data is in an online Turso database. A timer service starts the reminders and the sheet sync.

## 1. Online database (Turso)
1. Create a database at https://turso.tech, in the region closest to India.
2. Copy its URL (`libsql://...`) and create an auth token with read and write access.

## 2. Copy the data (once)
1. Stop the app on the PC, so nothing is saved after the copy and two copies never update the sheet.
2. Put `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in a local `.env` (never commit it).
3. `node scripts/to-turso.mjs "<path to app.db>"`. It refuses a database that is not empty and checks every row count.

## 3. Vercel
Import the repository. `vercel.json` has the build settings. Environment variables:

| Name | Value |
|---|---|
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | From step 1 |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | The whole content of `service-account.json` |
| `SPREADSHEET_ID`, `SHEET_TABS` | As in the PC's `.env` |
| `APP_URL` | The Vercel address, e.g. `https://psm-tasks-web.vercel.app` |
| `CRON_SECRET` | A long random text |
| `SMTP_*`, `EMAIL_SKIP`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY`, `NOTION_*` | As in the PC's `.env`, if used |

Do not set `PORT`, `DATA_DIR` or `GOOGLE_SERVICE_ACCOUNT_FILE`.

## 4. Timer
Vercel's free plan runs timers once a day only. In a free service such as cron-job.org, open
`https://<address>/api/cron` every 5 minutes with the header `Authorization: Bearer <CRON_SECRET>`.

## Limits
- Files attached to a task: 4 MB together in one upload (20 MB on a PC).
- Background work may take 5 minutes at most (reference documents took up to 3 minutes so far).
- The free (Hobby) plan is for personal, non-commercial use.
