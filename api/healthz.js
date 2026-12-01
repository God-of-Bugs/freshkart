// api/healthz.js — plain Node health check for the Vercel deploy.
// No build step needed: Vercel deploys this file as-is.
// vercel.json rewrites GET /healthz → /api/healthz.
export default function handler(req, res) {
  res.status(200).json({ ok: true });
}
