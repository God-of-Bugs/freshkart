/**
 * server/standalone.ts — NEW FILE (FreshKart backend deploy, 2026-12-01)
 *
 * Standalone deploy entry for the FreshKart full-stack app. Run with Bun:
 *
 *   bun install            (installs deps incl. @libsql/client, nodemailer)
 *   bun run build:client   (bundles the React client into client/dist)
 *   bun server/standalone.ts
 *
 * What it does:
 * - Serves the built client from ./client/dist (SPA fallback to index.html).
 * - Serves POST /actions — the same `{action, args}` RPC the Hatch runtime
 *   serves — by dispatching to the real `server/src/actions.ts` module.
 * - Builds the action `Ctx` itself: drizzle DB (Turso libsql, or a local
 *   SQLite file), no-op invalidateQueries/emit, a stub agent (the OTP
 *   fallback task was removed from actions.ts), and an SMTP transport for
 *   the privileged `sendOtpEmail` contract (the Hatch Gmail CLI does not
 *   exist on the deploy host — OTP email goes out over SMTP instead).
 * - Runs drizzle migrations from ./drizzle on boot.
 * - GET /healthz for the host's health checks.
 *
 * WHY the module alias below: `actions.ts` imports the OTP-email contract
 * from `@space/privileged`, which the Hatch toolchain normally resolves to
 * a generated file (`server/.generated/privileged.contract`). That file
 * does not exist outside the Hatch environment, so this entry aliases the
 * import to `src/privileged.ts` itself. Only the contract *descriptors*
 * are used — the Gmail-CLI handler code in that file is never called here;
 * `executePrivileged` below sends the email over SMTP instead.
 *
 * Env vars (see .env.example — never commit real values):
 *   TURSO_DATABASE_URL, TURSO_AUTH_TOKEN  — or DATABASE_URL=file:./app.db
 *   ADMIN_EMAIL, ADMIN_PASSWORD_HASH      — owner login (see gen-admin-hash.mjs)
 *   OTP_HMAC_SECRET (optional)            — else a per-DB secret is used
 *   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_APP_PASSWORD — OTP email
 *   PORT (Render sets this)
 *
 * Payment is deliberately NOT wired here: Mayank deferred payment work
 * (2026-12-01). processPayment stays in demo mode until the payment fix lands.
 */

import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import nodemailer from "nodemailer";
import type { Ctx } from "@hatch/space-sdk";
import * as schema from "./src/schema";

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

/* ── database ───────────────────────────────────────────────────────── */

const tursoUrl = process.env.TURSO_DATABASE_URL;
const libsql = tursoUrl
  ? createClient({ url: tursoUrl, authToken: process.env.TURSO_AUTH_TOKEN })
  : createClient({ url: process.env.DATABASE_URL ?? "file:./app.db" });
const db = drizzle(libsql, { schema });

/* ── OTP email over SMTP ────────────────────────────────────────────── */

let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;
function getTransporter() {
  if (transporter) return transporter;
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_APP_PASSWORD;
  if (!host || !user || !pass) return null;
  const port = Number(process.env.SMTP_PORT ?? 465);
  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  return transporter;
}

async function sendOtpEmailViaSmtp(args: { to: string; code: string }): Promise<{
  sent: boolean;
  detail: string;
}> {
  const t = getTransporter();
  if (!t) {
    return {
      sent: false,
      detail: "SMTP is not configured on this host (SMTP_HOST/SMTP_USER/SMTP_APP_PASSWORD).",
    };
  }
  try {
    await t.sendMail({
      from: process.env.SMTP_USER,
      to: args.to,
      subject: "Your FreshKart login code",
      text:
        "Your FreshKart one-time login code is " +
        args.code +
        ". It is valid for 10 minutes. " +
        "If you did not request this code, you can ignore this email.",
    });
    return { sent: true, detail: "Login code email sent." };
  } catch (err) {
    return {
      sent: false,
      detail: "SMTP send failed: " + (err instanceof Error ? err.message : String(err)),
    };
  }
}

/* ── action context ─────────────────────────────────────────────────── */

function buildCtx(): Ctx {
  const ctx = {
    slug: "freshkart",
    invocationId: randomUUID(),
    spaceDir: process.cwd(),
    db: () => db,
    viewer: undefined,
    blobs: {
      put: async () => {
        throw new Error("Blob storage is not available in the standalone deploy.");
      },
      getUrl: async () => {
        throw new Error("Blob storage is not available in the standalone deploy.");
      },
      delete: async () => {
        throw new Error("Blob storage is not available in the standalone deploy.");
      },
      head: async () => null,
      list: async () => [],
    },
    executePrivileged: async (contract: { name: string }, args: unknown) => {
      if (contract.name === "sendOtpEmail") {
        return sendOtpEmailViaSmtp(args as { to: string; code: string });
      }
      throw new Error("Unknown privileged contract: " + contract.name);
    },
    // The OTP fallback agent task was removed from actions.ts; this stub only
    // exists so the Ctx shape is complete if any action ever calls it.
    agent: {
      spawnTask: async () => {
        console.warn("[standalone] ctx.agent.spawnTask is not supported here; skipping.");
        return { agentId: "standalone-noop" };
      },
    },
    inference: undefined,
    tool: undefined,
    emit: () => {},
    invalidateQueries: () => {},
  };
  return ctx as unknown as Ctx;
}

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

async function handleActions(req: Request): Promise<Response> {
  let body: { action?: string; args?: unknown } | null = null;
  try {
    body = (await req.json()) as { action?: string; args?: unknown };
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const name = body?.action;
  const action = name ? (Actions as Record<string, unknown>)[name] : undefined;
  if (!name || !action || typeof action !== "object") {
    return Response.json({ error: "Unknown action: " + String(name) }, { status: 404 });
  }
  const def = action as {
    request: { parse: (v: unknown) => unknown };
    handler: (ctx: Ctx, args: never) => Promise<unknown>;
  };
  let args: unknown;
  try {
    args = def.request.parse(body?.args ?? {});
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid request.";
    return Response.json({ error: "Invalid arguments: " + msg }, { status: 400 });
  }
  try {
    const data = await def.handler(buildCtx(), args as never);
    return Response.json({ data });
  } catch (err) {
    // Message only — never leak a stack trace to the client.
    return Response.json(
      { error: err instanceof Error ? err.message : "Action failed." },
      { status: 500 },
    );
  }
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
      return handleActions(req);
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

await migrate(db, { migrationsFolder: join(ROOT_DIR, "drizzle") });
console.log(
  `[freshkart] listening on http://${HOST}:${PORT} (db: ${tursoUrl ? "Turso" : "local file"})`,
);
