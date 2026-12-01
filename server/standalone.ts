/**
 * server/standalone.ts — standalone deploy entry for the FreshKart app.
 * Run with Bun:
 *
 *   bun install            (installs deps incl. @libsql/client, nodemailer)
 *   bun run build:client   (bundles the React client into client/dist)
 *   bun server/standalone.ts
 *
 * What it does:
 * - Serves the built client from ./client/dist (SPA fallback to index.html).
 * - Serves POST /actions — the same `{action, args}` RPC the Hatch runtime
 *   serves — by dispatching to the real `server/src/actions.ts` module.
 * - GET /healthz for the host's health checks.
 * - Runs drizzle migrations on boot.
 *
 * The deploy logic itself (DB, SMTP OTP email, action context, dispatch,
 * migrations) lives in `src/deploy-core.ts` — shared with the Vercel
 * serverless entry (`api/actions.entry.ts`), which cannot use Bun APIs.
 * This file only adds the Bun-only parts: the `@space/privileged` module
 * alias (Bun.plugin), the HTTP server (Bun.serve) and static files
 * (Bun.file).
 *
 * WHY the module alias below: `actions.ts` imports the OTP-email contract
 * from `@space/privileged`, which the Hatch toolchain normally resolves to
 * a generated file (`server/.generated/privileged.contract`). That file
 * does not exist outside the Hatch environment, so this entry aliases the
 * import to `src/privileged.ts` itself. Only the contract *descriptors*
 * are used — the Gmail-CLI handler code in that file is never called here;
 * `executePrivileged` in deploy-core sends the email over SMTP instead.
 *
 * Env vars (see .env.example — never commit real values):
 *   TURSO_DATABASE_URL, TURSO_AUTH_TOKEN  — or DATABASE_URL=<redacted>
 *   ADMIN_EMAIL, ADMIN_PASSWORD_HASH      — owner login (see gen-admin-hash.mjs)
 *   OTP_HMAC_SECRET (optional)            — else a per-DB secret is used
 *   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_APP_PASSWORD — OTP email
 *   PORT (Render sets this)
 *
 * Payment is deliberately NOT wired here: Mayank deferred payment work
 * (2026-12-01). processPayment stays in demo mode until the payment fix lands.
 */

import { join } from "node:path";
import { createDb, ensureMigrated, handleActionsRequest } from "./src/deploy-core";

// Alias "@space/privileged" to the contract definitions in src/privileged.ts
// (see the header comment). Must run before actions.ts is imported.
Bun.plugin({
  name: "freshkart-space-privileged-alias",
  setup(build) {
    build.onResolve({ filter: /^@space\/privileged$/ }, () => ({
      path: join(import.meta.dir, "src", "privileged.ts"),
    }));
  },
});

// Dynamic import: the alias above must be registered first.
const { Actions } = (await import("./src/actions.ts")) as typeof import("./src/actions");

const PORT = Number(process.env.PORT ?? 3000);
const HOST = "0.0.0.0";

const db = createDb();
const tursoUrl = process.env.TURSO_DATABASE_URL;

/* ── HTTP server ────────────────────────────────────────────────────── */

const CLIENT_DIR = join(import.meta.dir, "..", "client", "dist");
const ROOT_DIR = join(import.meta.dir, "..");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function extOf(path: string): string {
  const i = path.lastIndexOf(".");
  return i >= 0 ? path.slice(i) : "";
}

async function serveFile(path: string): Promise<Response | null> {
  const f = Bun.file(path);
  if (!(await f.exists())) return null;
  return new Response(f, { headers: { "content-type": MIME[extOf(path)] ?? "application/octet-stream" } });
}

Bun.serve({
  port: PORT,
  hostname: HOST,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") {
      return Response.json({ ok: true });
    }
    if (url.pathname === "/actions" && req.method === "POST") {
      return handleActionsRequest(req, db, Actions);
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method not allowed.", { status: 405 });
    }
    // robots.txt / sitemap.xml live at the repo root.
    if (url.pathname === "/robots.txt" || url.pathname === "/sitemap.xml") {
      const f = await serveFile(join(ROOT_DIR, url.pathname.slice(1)));
      if (f) return f;
    }
    // Static client files, then SPA fallback to index.html.
    const clean = url.pathname.replace(/^\/+/, "");
    if (clean && !clean.includes("..")) {
      const f = await serveFile(join(CLIENT_DIR, clean));
      if (f) return f;
    }
    const index = await serveFile(join(CLIENT_DIR, "index.html"));
    if (index) return index;
    return new Response("Client build not found. Run `bun run build:client` first.", {
      status: 500,
    });
  },
});

/* ── boot: migrations, then listen ───────────────────────────────────── */

await ensureMigrated(db);
console.log(
  `[freshkart] listening on http://${HOST}:${PORT} (db: ${tursoUrl ? "Turso" : "local file"})`,
);
