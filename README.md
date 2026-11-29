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
cannot call it. The public form always uses the real backend, independently of
the dashboard's offline demo setting. Opening the dashboard after submitting
loads the saved records. Incomplete services do not fulfill their selected schedule.

The hosted API is `https://waste-dashboard-hcgx.vercel.app`. Set
`NEXT_PUBLIC_API_BASE_URL` to this URL in the frontend's Vercel environment and
redeploy the frontend after changing it. Deploy the latest `backend/` code to
the backend project as well: older deployments return 404 for `/pickups/options`.
Configure `SUPABASE_URL`, `SUPABASE_KEY`, `SUPABASE_SECRET_KEY`, `ADMIN_USERNAME`,
`ADMIN_PASSWORD`, and `AUTH_SECRET` on the hosted backend; local `.env` files
are not uploaded to Vercel.
