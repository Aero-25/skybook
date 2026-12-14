# SkyBook

SkyBook is the small booking console behind the public **Iventure** website.

**True Travel has merged into Iventure** (December 2026) and is no longer a brand in SkyBook. Its website stays up until the end of February 2027 and still takes bookings: booking-api books each one as an Iventure booking (IV reference, Iventure emails and invoices), with `metadata.site_brand = 'true-travel'`. The guest's confirmation email opens with a welcome note explaining that Iventure now looks after the booking, and staff see "booked on the True Travel site" on the reservation. Older True Travel bookings were moved to Iventure by migration `202612140002` (`metadata.former_brand` keeps the old brand, and the migration shows how to undo it). The brand list lives in `RETIRED_BRANDS` in `supabase/functions/booking-api/index.ts`. It is deliberately simple and looks and works like SkyTrack (the Sea Breeze console): a top bar, seven pages, plain cards and tables.

## What it does

1. **Reservations** — booking requests submitted on the two websites arrive as *provisional* and wait here. Staff review them and **Approve** (they become finalised bookings) or **Decline**.
2. **Bookings** — manual bookings entered by staff (phone, WhatsApp, walk-in, cruise liner groups). The booking form is the same one SkyBook has always used, including split payments, guides, pickup schedules and custom fields.
3. **Tours** — the shared tour catalogue used by both websites and by the booking form.
4. **Reports** — the five reports (Sales, Payment process, Agent / booked-by, Invoiced, Guides & skippers) as tabs over one filter row (date presets, custom range, brand). Each has KPI tiles with change versus the previous period, charts with hover detail, the underlying tables, and a PDF download. Plus a bookings CSV export and the website analytics page.
   The Guides & skippers report counts **trips**: bookings with the same guide (or skipper) on the same day and the same trip — AM or PM — share a car or boat and count once. A booking's trip comes from the tour's "Guide's trip" / "Skipper's trip" setting (for combos where each does one part), otherwise from its departure time. A combo with the name entered twice covers both the AM and the PM trip. A booking with no departure takes the tour's departure when the tour has only one (the morning boat cruise); otherwise it joins that person's other trip that day (the AM one if there is one), and several such bookings on a day with nothing else share one trip — they are listed so the departure can be set if one really was a separate trip. **Book a launch** on the report records a guide running their own launch (person, date, AM or PM, optional note; `crew_launches` table): it counts as a skipper trip for that person, shared with any booking they skippered on the same trip, and can be removed from the Launches card. Pick a person for their trips (each trip with the bookings that shared it) and download it as a PDF. **Car and Guides** (hired cars, each with its own guide, for big groups) is a choice in the guide dropdown with a number of cars instead of one line per car; the booking keeps the count in `metadata.car_and_guides`, and each car counts as a trip of its own, never shared with another booking.
5. **Users** — who can sign in, and which pages they can see. Also the list of guides and skippers offered on the booking form (`crew_members` table): add new people, or retire someone who has left so they drop out of the dropdown while their name stays on past bookings and in reports. Staff can also add a new guide or skipper straight from the booking popup with **+ New guide** / **+ New skipper**.
6. **Dashboard** — today's tours, new website reservations, the next seven days and unpaid balances.
7. **Calendar** (the landing page) — month, week and day views of every booking by tour date. Click a day to create a booking or a cruise liner booking on that date, see who is on it, or print the arrivals sheet.

## Files

| Path | Purpose |
|---|---|
| `admin.html` | Workspace gateway: Design Studio, Booking Admin, Site Analytics and the app downloads |
| `login.html` | Sign in (`assets/js/skybook-login.js`) |
| `design-admin.html`, `tour-editor.html` | Design Studio for the public sites (`assets/js/admin.js`, `assets/css/admin.css`) |
| `booking-admin.html` | The console page (`assets/js/skybook-admin.js`, `assets/css/skybook.css`) |
| `analytics.html` | Website traffic analytics for both brands |
| `portal.html`, `review.html` | Guest-facing pages linked from emails (use `assets/css/booking.css`) |
| `assets/js/booking-shared.js`, `assets/js/shared.js` | Shared Supabase / booking-api client used by the console and both public sites |
| `assets/js/skybook-support.js` | The "Report an issue" bubble on signed-in pages: screenshot, mark-up and support ticket email (see `docs/support-tickets.md`) |
| `supabase/` | Database migrations and the `booking-api`, `payment-*` and `daily-brief` Edge Functions |
| `sw.js`, `manifest.webmanifest` | PWA / push support |

## Backend

Everything talks to the shared Supabase project through the `booking-api` Edge Function (`admin/bootstrap`, `admin/bookings`, `admin/services`, `admin/users`, …). Both public sites post website bookings to the same API; those arrive in SkyBook as reservations.

## Run locally

```sh
node scripts/smoke-server.mjs        # serves the static site at http://127.0.0.1:4173
```

Open `http://127.0.0.1:4173/admin.html` (the workspace gateway) and sign in with a SkyBook user. The local instance uses the live Supabase backend, so it shows real data.

## Payment rule

A booking whose **Payment Process** is set (Cash, Card, EFT, Voucher, FOC, Invoiced) is fully paid, whether it is set when the booking is created or later. The API settles its payment row for the full total and records the settlement by method; the console shows nothing outstanding. Setting or correcting the Payment Process later moves the settled amount to that method, so a booking marked "Paid (method not recorded)" can be corrected and the reports follow. **FOC** and **Invoice** carry no rate: the booking total is 0 and nothing is owed in SkyBook (Invoice is for agent and cruise groups billed outside SkyBook; they appear in the Invoiced report by who is billed). A price override of 0 is a real price — leave the field blank to use the pax price. `supabase/migrations/202609290001_skybook_payment_process_means_paid.sql` applies the same rule to existing bookings.

## Split payments

A guest who pays with more than one method gets one row per method, either on the booking form (Split Payment) or with "Record payment" on the booking. All rows are checked first (amounts, and on the booking form that they add up to the amount due), then sent in one request and recorded together, so a booking is never left with only some of its payments. Each method becomes its own transaction, so the Payment Process report counts every method; the booking shows as "Split · Cash + Card". Methods are read from all of a booking's transactions, so a cash deposit finished later by card (with "Record payment" or by setting the Payment Process) is a split payment too. `supabase/migrations/202610060001_skybook_split_payment_repair.sql` repairs bookings left part-paid by the old behaviour, and `202610070001_skybook_payment_process_and_split_repair.sql` marks past bookings without a payment process as paid and labels every booking paid by more than one method as split.

## Deploy

Static site — deploy the repository root to the admin domain (Cloudflare, `wrangler.jsonc`). Point both public sites at the same Supabase backend.

Backend changes are deployed separately from the repo root:

```sh
supabase link --project-ref asagrwkixsaltkkrqdsz
supabase db push                          # applies pending migrations
supabase functions deploy booking-api     # deploys the Edge Function
```

> **Caution (December 2026):** the production migration history is out of step with this folder. Migrations `202609290001` to `202610070005` were applied by hand and are not recorded as applied, and production records an extra `20261014124852`. `supabase db push` would run those data repairs (payments, splits, crew clean-up) a second time. Until the history is repaired, apply a new migration with `supabase db query --remote -f <file>` and record it with `supabase migration repair --status applied <version>`.

## Smoke tests

```sh
SKYBOOK_ADMIN_USERNAME=... SKYBOOK_ADMIN_PASSWORD=... npm run test:smoke
```

## Related repositories

- `iventure-site`
- `true-travel-site` (closing end of February 2027; its bookings arrive as Iventure bookings)
