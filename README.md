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

- **Dashboard** (`/`) and **Records** (`/records`): pickup records with filters, **Export CSV** and **Export PDF** (report of the current filters). Export PDF first opens **Invoice rows for the PDF**: the report's missing invoices are filled in, **+ Add row** adds more (location, month, invoice #, amount, date received, initials), ✕ removes one, and **Blank rows** sets how many empty rows follow for handwriting (0–100). The PDF's Invoice record section lists every row and continues onto as many pages as needed, with the column headings repeated. The rows are kept in that browser as a draft for the next export; amounts that aren't numbers are flagged before download. Each summary card also shows the change from the period just before the selected dates, with the same filters: pick November and the cards say "+12 vs October" (green when it went the good way, red when it didn't; pickup counts and average fullness are shown without a verdict). Rates are compared in percentage points, and nothing is shown when there's no data that far back. Volumes swing with the academic calendar, so compare like periods (e.g. October vs November, not November vs December).
- **Schedule** (`/schedule`): choose pickup days for every scheduled service and see the estimated overflow risk change as you edit. **Save schedule** stores the days on the server as the team schedule and re-plans the crew's routes on them; everyone who opens the tab gets the team schedule (an "Unsaved changes" badge shows edits not saved yet). **Upload schedule** loads pickup days from an Excel (.xlsx) or CSV file: it finds the account or building, waste type and days columns (days written like "Mon/Wed/Fri", "MWF", "M-F", or one column per day marked X), shows what will change and which rows it couldn't match, and **Apply** sets the scheduler (review, then Save). `docs/sample-schedule-upload.xlsx` is an example file; the scheduler's own Export CSV also uploads back. **Export PDF** downloads the schedule as it stands, edits included. The widget also has Export CSV / JSON and Import JSON.
  - **Seasons:** the bar at the top says which schedule the crew runs: **Semester**, or **Summer & breaks** (the model's summer days, about 294 lifts a week instead of about 400). Each season has its own saved team schedule, so the break schedule can be prepared ahead under **View**. **Switch crew to…** changes the season for everyone and re-plans the routes on that season's days; the pickup review starts fresh from the switch, so the summer drop isn't read as "cut everything". Switching is manual.
  - **Pickup review** (top of the Schedule tab): suggests schedule changes from the fullness the crew logs at each pickup. Rules are in `frontend/src/lib/pickupReview.ts` (`RULES`).
    - **Adds, weekly:** a service with 2+ pickups 90%+ full or overflowing in the last 7 days gets one more pickup day, spaced as evenly as possible.
    - **Cuts, monthly:** a service is offered one fewer day only after 4 weeks on the same days, with readings in 3+ of those weeks (at least 60% of its scheduled pickups), no overflows, nothing 90%+ full, and an average under the model's audit threshold (or, without one, low enough that the remaining pickups would average 70% or less). It uses the model's drop pattern when the service is on the model's days.
    - Only readings since a service's days last changed count (from the saved team schedules, `GET /schedule/history`), so a new schedule is judged on its own data. Services that look light but aren't ready are listed as "running light" with the date their cut review opens.
    - **Approve** puts the change in the scheduler (then Save schedule as usual, or "Approve all and save for the team"). **Skip** hides an add for a week and a cut until the next 4-week review, in that browser.
    - Pickups are matched to services by building name and waste stream ("Mendocino Hall" → MENDOCINO). Pickups that can't be matched are listed; link a bin by hand with the optional `dumpsters.service_key` column (added by `crew_schema.sql`).

- **Crew** (`/crew`): add, edit or remove crew members (trucks they can drive, days they work, shift hours, max container lifts per shift). Google OR-Tools (CP-SAT) assigns each day's trucks to the crew: everyone covers only trucks and days they can work, stays within their shift limit, drives one truck a day, and shifts are shared out evenly while drivers keep their usual routes where possible. Stops nobody can cover are listed in red. Each driver gets a route sheet with stops in time-window order.
  - **Shift hours:** each worker has a start and end time (default 5:00 AM–1:30 PM). A driver only gets stops whose pickup window they're on shift for (at least 30 minutes of it, or all of a shorter window), and their stops must fit in their hours: at an assumed 3 minutes per container lift, the stops in any stretch of time can't need more minutes than they're on shift in it (`MINUTES_PER_LIFT`, `MIN_OVERLAP_MIN` in `backend/utils/route_assignment.py`). Stops nobody can cover say why: nobody drives that truck that day, nobody is on shift during the window, or everyone on shift is already full.
  - **On-call pickups:** roll-offs and event/temporary bins aren't on a fixed day. **Request pickup** picks the bin, the date, an optional note and (for roll-offs) how full it is. Requests for today through the next 6 days go onto that day's routes at the location type's usual time window, and OR-Tools gives them to a driver like any other stop (marked **On call** on the route sheet); later ones wait until they're within 6 days. Each request shows its driver and status until it's marked **Done** or **Cancelled**; a bin requested 4+ times in 4 weeks is flagged as a candidate for the regular schedule. **+ Add event** is for games, festivals and move-ins: enter the event's name and date and tick its bins (tick a location to take all its streams), and each bin gets a pickup request for the morning after (Monday when that's a Sunday; the pickup date can be changed). They're marked **Event** in the list with the note "After <event>", and go on the routes like any other request.
  - **Upload crew:** load a staff list from Excel (.xlsx) or CSV instead of adding people one by one. It reads a name column (or first + last), the days each person can work ("Mon-Fri", "MWF", or one column per day marked X) and, if present, employee ID, trucks ("Landfill, Recycling", "All", or one column per truck), max per shift, overtime, status and shift hours (a "Shift"/"Hours" column like "5:00 AM - 1:30 PM" or "5am-1:30pm", or separate start and end columns). People are matched to the current crew by employee ID, else by name; the preview shows who is new, what changes for whom and which rows were skipped, with an option to mark everyone not in the file inactive. Applying saves them all and re-plans the routes once. `docs/sample-crew-upload.xlsx` is an example file.
  - **Short-staffed weeks:** each worker has an *overtime lifts* allowance (default 10). When the crew is short, routes grow: a driver can go up to that many lifts over their normal max, and can run a second truck the same day (never more than two). The solver only does this to cover stops that would otherwise be missed, and the page marks it with **OT** and **2 trucks** badges and a short-staffed notice.
  - After pulling this change into an existing Supabase project, run `backend/crew_schema.sql` again: it adds the `overtime_lifts` column.

The dashboard filters are hidden on the Schedule and Crew pages because they don't apply to them.

## Setting up the Crew page

1. Run `backend/crew_schema.sql` in the Supabase SQL editor (creates `crew_workers`, `crew_route_plans`, `pickup_schedules`, `schedule_season` and `oncall_requests`, and adds shift hours to workers; safe to run again after updates). **Run it again after pulling these changes**: shift hours, seasons and on-call requests need its new columns and tables. Until it's run, adding or editing a worker fails (the shift columns are missing), switching seasons, saving a break schedule and on-call requests fail with a "tables are missing" message, and routes keep using the semester schedule with no on-call stops.
2. `pip install -r backend/requirements.txt` (adds `ortools`).
3. Configure `SUPABASE_SECRET_KEY` on the backend. Crew and Schedule tables are private; a publishable key cannot read or write them.
4. The API reads `frontend/public/pickup/pickup-data.json` locally and falls back to the committed `backend/data/pickup-data.json` when deployed without the frontend folder. `PICKUP_DATA_PATH` overrides both paths. After updating model data, run `python backend/sync_schedule_data.py` and commit the refreshed snapshot before deploying the backend.

Routes re-assign by themselves: saving a worker or the team schedule, switching seasons, or requesting or closing an on-call pickup for this week re-solves them, and opening the Crew page after new schedule data arrives re-solves them once. The Crew page plans from the team schedule saved on the Schedule tab; services nobody has saved use the model's recommended days. Saved days are matched on account number and waste stream, so they still apply after new client data.

## When new client data arrives

From the `waste-optimization` project:

```bash
.venv/Scripts/python -I src/update_dashboard.py path/to/new-workbook.xlsx
```

It re-runs the model, copies the new `pickup-data.json` and schedule widget into `frontend/public/pickup/`, lists which services' days changed. Deploy, and the live routes update the next time someone opens the Crew page.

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

`frontend/public/pickup/pickup-data.json` and `sac-pickup-schedule.js` come from the `waste-optimization` project (see "When new client data arrives"). Schedules people saved in their browser still apply after an update, because they match on account number and waste stream. Set the crew's real daily capacity in `frontend/src/app/schedule/page.tsx` (`MAX_LIFTS_PER_DAY`, now 100).

The recommended days are chosen by Google OR-Tools (CP-SAT) in `src/pipeline.py`: one day pattern per service that keeps each bin near its safest pattern while evening out each truck's weekday lifts. The weights are in the pipeline's ASSUMPTIONS block (`MOVE_PENALTY` sets how readily it moves services that are already on good days).
