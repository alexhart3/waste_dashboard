# waste_dashboard
SacState Office of Sustainability dumpster pickup dashboard.

## Collection form

Open **Log pickup** (`/log-pickup`) directly or from the dashboard navigation.
It is a standalone public form and does not require sign-in. The dashboard and
records still require administrator sign-in. The form reads bins and
contamination categories from the database. Drivers do not select a scheduled
service; form submissions record the collection without changing schedule entries.
Overflowing saves a 100% fill level and an overflow flag. Drivers do not enter
collection costs. Photos are optional JPG/JPEG, PNG, or WebP selections up to
25 MB. The browser resizes them to a maximum edge of 1600 pixels and compresses
them to JPEG before uploading (target 1.5 MB, always within the 3 MB API limit).
The backend verifies the image, strips metadata, and stores a resized JPEG in
the private `pickup-photos` Supabase bucket. `photo_url` stores its stable
`storage://pickup-photos/...` reference; the authenticated dashboard API returns
one-hour signed viewing URLs. Legacy photo links remain supported.

Backend setup:

1. Apply `backend/pickup_submission.sql` in the project's Supabase SQL editor
   after the existing dashboard schema. It installs a transaction that saves
   the pickup and selected schedule fulfillment together and creates the
   private photo bucket. Reapply it when upgrading from the earlier cost form.
2. Add `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`) to
   `backend/.env` and the deployed backend's environment. Keep this key on the
   backend only; never use a `NEXT_PUBLIC_` variable for it. Existing read keys
   and administrator authentication continue to use their existing settings.
3. Restart the backend and deploy the updated frontend/backend for hosted use.

`GET /pickups/options` and `POST /pickups` are public form endpoints. A submission
UUID is reused on retries to prevent duplicates.
The save function is executable only by `service_role`; public database clients
cannot call it. The public form and dashboard use the live backend.
Opening the dashboard after submitting
loads the saved records. Incomplete services do not fulfill their selected schedule.

The hosted API is `https://waste-dashboard-hcgx.vercel.app`. Set
`NEXT_PUBLIC_API_BASE_URL` to this URL in the frontend's Vercel environment and
redeploy the frontend after changing it. Deploy the latest `backend/` code to
the backend project as well: older deployments return 404 for `/pickups/options`.
Configure `SUPABASE_URL`, `SUPABASE_KEY`, `SUPABASE_SECRET_KEY`, `ADMIN_USERNAME`,
`ADMIN_PASSWORD`, and `AUTH_SECRET` on the hosted backend; local `.env` files
are not uploaded to Vercel.
## Pages

- **Dashboard** (`/`) and **Records** (`/records`): pickup records with filters, **Export CSV** and **Export PDF** (report of the current filters).
- **Schedule** (`/schedule`): choose pickup days for every scheduled service and see the estimated overflow risk change as you edit. **Save schedule** stores the days on the server as the team schedule; everyone who opens the tab gets the team schedule (an "Unsaved changes" badge shows edits not saved yet). **Upload schedule** loads pickup days from an Excel (.xlsx) or CSV file: it finds the account or building, waste type and days columns (days written like "Mon/Wed/Fri", "MWF", "M-F", or one column per day marked X), shows what will change and which rows it couldn't match, and **Apply** sets the scheduler (review, then Save). `docs/sample-schedule-upload.xlsx` is an example file; the scheduler's own Export CSV also uploads back. **Export PDF** downloads the schedule as it stands, edits included. The widget also has Export CSV / JSON and Import JSON.

Export the saved schedule as PDF or CSV to share it with your third-party collection provider. Saving does not send the schedule automatically.

The dashboard filters are hidden on the Schedule page because they don't apply to it.

## Setting up saved schedules

1. Run `backend/schedule_schema.sql` in the Supabase SQL editor (creates `pickup_schedules`; safe to run again and preserves existing saved schedules).
2. Configure `SUPABASE_SECRET_KEY` on the backend. Saved schedules are private; a publishable key cannot read or write them.
3. The API reads `frontend/public/pickup/pickup-data.json` locally and falls back to the committed `backend/data/pickup-data.json` when deployed without the frontend folder. `PICKUP_DATA_PATH` overrides both paths. After updating model data, run `python backend/sync_schedule_data.py` and commit the refreshed snapshot before deploying the backend.

Saved days are matched on account number and waste stream, so they still apply after new client data. New services use the model's recommended days until edited.

## When new client data arrives

From the `waste-optimization` project:

```bash
.venv/Scripts/python -I src/update_dashboard.py path/to/new-workbook.xlsx
```

It re-runs the model, copies the new `pickup-data.json` and schedule widget into `frontend/public/pickup/`, lists which services' days changed. Deploy, and the schedule data updates the next time someone opens the Schedule page.

Before deploying a backend-only project, refresh and verify its schedule snapshot:

```bash
python backend/sync_schedule_data.py
python backend/sync_schedule_data.py --check
```

## Running the frontend

Needs Node.js 20.9 or newer (Next.js 16).
For a fresh backend installation, use Python 3.10 or newer (3.12 recommended)
and install `backend/requirements.txt`. Restart running dev servers after updating
Next.js dependencies; an old server process cannot use the new runtime files.

## Backend tests

```bash
cd backend
SUPABASE_URL=https://test.supabase.co SUPABASE_KEY=test python -m unittest discover -s tests
```

```bash
cd frontend
npm install
npm run dev
```

## Schedule data

`frontend/public/pickup/pickup-data.json` and `sac-pickup-schedule.js` come from the `waste-optimization` project (see "When new client data arrives"). Schedules people saved in their browser still apply after an update, because they match on account number and waste stream.

The recommended days are chosen by Google OR-Tools (CP-SAT) in `src/pipeline.py`: one day pattern per service that keeps each bin near its safest pattern while evening out each truck's weekday lifts. The weights are in the pipeline's ASSUMPTIONS block (`MOVE_PENALTY` sets how readily it moves services that are already on good days).
