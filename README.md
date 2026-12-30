# 365 Concierge

Trip planner, guest companion and supplier confirmations for Zim365 Travel.

- `public/` is the website, hosted on Vercel.
- `api-neon/index.mjs` is the backend. It runs as a Neon Function called `api`, next to the database, and handles sign-in, private guest and supplier links, and saving.
- `db/` holds the database structure.

This repository is public. Guest details, phone numbers and passwords live only in the database: never commit them here.

## Enquiries, quotations, payments and operators
`db/005-business.sql` adds enquiries, bills (quotation, invoice, receipt), payments, checklists, opt-in client location and operator logins.
- Public enquiry form: `/#enquire`, or `/#enquire-<operator id>` for one operator.
- Operators see only their own trips and everything attached to them. The rule is enforced in `api-neon/index.mjs` (`mine`, `operatorCheck`).
- Clients see only bills made out to them, never drafts. Payment slips are private to that client and the team.
- Location keeps one latest place per client, only while they share it.

## Automatic messages, live flights and the Android app
Switched off since 30 Dec 2026: client location and live flights. The app shows simulated demos to the team instead; the database refuses real locations (see the end of `db/006-automatic.sql`).
- `api-neon/auto.mjs` is a second Neon Function (`auto`), run every 5 minutes by a schedule trigger on `/tick`. It sends due WhatsApp messages with approved templates, takes replies on `/auto/hook`, and follows flights with Flightradar24. Tables: `db/006-automatic.sql`.
- An admin connects both services in the app (Automatic messages, then Connect). Keys are stored encrypted and are never sent back to the browser.
- `mobile/` is a small Android app around the web app. It keeps sharing a client's location with the screen off, only while they choose to, with a notice and a Stop button. GitHub Actions builds the test version.
