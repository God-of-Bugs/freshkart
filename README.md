# FreshKart

Full-stack grocery store — backend with admin auth + sessions; checkout runs in demo mode until live payment keys are connected.

**Repository:** https://github.com/God-of-Bugs/freshkart

## What it is

- Full-stack grocery store: React frontend, TypeScript server actions, Drizzle + SQLite database
- 24 products with search, filter, sort and veg-only toggle
- Cart, wishlist, product detail, checkout and order tracking
- Admin panel: add / edit / delete products, dashboard stats, order status, store inventory
- OTP login: 6-digit code by email, 10-minute expiry, hashed storage, attempt-limited
- Payments: UPI / Card validated on the server, recorded with a transaction reference; Cash on Delivery also works. Checkout is in demo gateway mode until live Razorpay / Stripe merchant keys are connected.
- Location-based stock: a logged-in customer sees availability only for their own city (Mumbai, Bengaluru, Delhi, Kolkata). Stock for all other cities is visible only to Admin.
- Design: calm, professional production palette — light background, white cards, one deep-green brand colour, Plus Jakarta Sans, all text in English. Locked to the light theme.

## Tech stack

- React 19 + TypeScript, Tailwind CSS
- Drizzle ORM, SQLite
- Bun

## Run it

```bash
bun install
bun run typecheck
bun run build
```

> Note: this repository was exported from the Muse-hosted build of FreshKart.
> Product photos (`client/src/assets/products/*.jpg`) are not included in this
> export because GitHub's file API used here only accepts UTF-8 text files.
> Add your own product images to `client/src/assets/products/` before building
> for production. The database file (`app.db`) and build output (`dist/`,
> `node_modules/`) are also intentionally excluded — see `.gitignore`.

## Project layout

- `client/src/` — React app (`App.tsx`, `api.ts`, `theme.css`)
- `server/src/` — server actions (`actions.ts`), schema (`schema.ts`), OTP email delivery (`privileged.ts`)
- `drizzle/` — SQL migrations, including store stock and OTP / payments
- `skills.md` — lessons learned while building and improving FreshKart

## Status

- OTP delivery works through the owner's connected Gmail account.
- Real-money payments still need live Razorpay / Stripe keys.
- The location-based availability tracker is data-ready (per-store stock); the live tracker UI is a future step.
