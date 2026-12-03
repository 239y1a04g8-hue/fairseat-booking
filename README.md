# FairSeat

FairSeat is a small event booking app built for the Snovasys Fresher Hiring Challenge. It uses a static HTML/CSS/JavaScript frontend, Supabase Auth, and PostgreSQL functions for seat inventory. The database is the source of truth; there is no in-memory booking state.

## Set up the database

1. Create a Supabase project at [supabase.com](https://supabase.com/) and open **SQL Editor**.
2. Run [`supabase/schema.sql`](supabase/schema.sql) once.
3. In **Project Settings → API**, copy the project URL and public anon/publishable key into [`supabase-config.js`](supabase-config.js).
4. In **Authentication → URL Configuration**, add your local and deployed site URLs to the allowed redirect URLs.
5. For a quick demo, turn off email confirmation under **Authentication → Providers → Email**. If you leave confirmation on, users need to verify their email before signing in.
6. Serve this folder over HTTP, for example with VS Code Live Server. Opening `index.html` directly as a `file://` URL may block authentication requests.

The Supabase public anon key is intended for browser use. Never paste a service role key or database password into this project. Row Level Security is enabled and booking writes go through owner-checking database functions.

## Deploy on Vercel

1. Create a GitHub repository and push this folder to its default branch.
2. Import the private GitHub repository into Vercel and deploy it as a static site. No build command is needed; use the repository root as the output directory.
3. Wait for the Vercel URL, then add that URL to Supabase Authentication's allowed URLs. Sign-up confirmation links should point back to the Vercel address.
4. Open the public URL in a private browser window and create a demo account to confirm the live setup.

Vercel serves the frontend only. The database and sign-in are handled by the persistent Supabase project. Keeping the GitHub repository private until the challenge deadline is compatible with a public Vercel site. The public URL and repository still need to be entered in the hackathon submission form by the participant.

## How seat safety works

- `create_hold` locks the event row with `SELECT ... FOR UPDATE`, then counts unexpired holds and confirmed bookings inside the transaction before inserting a two-minute hold. Requests for the same event serialize at that database row, so two clients cannot claim the same last seat.
- Availability is computed from `capacity - unexpired pending holds - confirmed bookings`. Expired holds stop counting immediately; `create_hold` also marks old rows expired as it touches that event.
- `confirm_hold` checks the authenticated owner, locks the hold and event, and uses a caller-provided UUID idempotency key. The database has a unique `(user_id, idempotency_key)` constraint and a unique `hold_id` constraint. Repeating confirmation returns the stored booking.
- Cancel and confirm functions look up rows by both identifier and `auth.uid()`. A different user cannot act on another user's hold or booking.
- A database trigger prevents lowering event capacity under existing inventory and prevents deletion once a confirmed booking exists.

## What's included

- Account creation and sign-in.
- Event creation, browsing, and live availability.
- Holds for one or more seats with a visible two-minute countdown, confirmation, and cancellation.
- A personal bookings list with booking cancellation.
- [`PROMPTS.md`](PROMPTS.md), the AI-assistance notes requested by the challenge.

Before sharing this as a working submission, connect a Supabase project, run the database setup, add the project's URL and public key, and deploy the site on Vercel. Keep the GitHub repository private until the challenge deadline, then make it public as required by the challenge.
