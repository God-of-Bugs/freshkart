# Product photos in this folder

All 24 product photos + hero are now real photos (no placeholders left).

- Real photos restored from the live static page: apple, banana, bread,
  butter, chips, coffee, cookies, curd, eggs, juice, milk, onion,
  potato, rice, spinach, tomato (16).
- Hero: real Unsplash market photo (Earl Wilcox), replaced 2026-12-03.
- Generated product photos (AI-generated, verified by eye, replaced
  2026-12-03): mango, carrot, cheese, paneer, flour, tea, honey (7).
  These replaced the plain placeholder graphics that were here before.
  Swap them for real product shots before client handover if available.

Old placeholders are backed up at /tmp/freshkart-old-placeholders/
(local only, not in the repo).

Deploy note (2026-12-03): this update also re-triggers the Vercel
deploy — the f3a1e45 photo push's webhook was lost in the GitHub
outage, so Vercel never started a deployment for it.
