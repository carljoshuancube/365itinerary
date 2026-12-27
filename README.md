# 365 Concierge

Trip planner, guest companion and supplier confirmations for Zim365 Travel.

- `public/` is the website, hosted on Vercel.
- `api-neon/index.mjs` is the backend. It runs as a Neon Function called `api`, next to the database, and handles sign-in, private guest and supplier links, and saving.
- `db/` holds the database structure.

This repository is public. Guest details, phone numbers and passwords live only in the database: never commit them here.
