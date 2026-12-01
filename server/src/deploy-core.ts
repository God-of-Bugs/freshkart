/**
 * server/src/deploy-core.ts — shared deploy logic (Render/Bun + Vercel/Node)
 *
 * Everything a standalone deploy host needs, written with Node-compatible
 * APIs only (no `Bun.*`). Two thin hosts use it:
 *
 * - `server/standalone.ts` — Bun: registers the `@space/privileged` module
 *   alias with Bun.plugin, dynamically imports `src/actions.ts`, and serves
 *   with Bun.serve + Bun.file.
 * - `api/actions.entry.ts` — Vercel: bundled with Bun.build (target node,
 *   alias resolved at build time) and run as a Node serverless function.
 *
 * Why the `Actions` module is a parameter, not an import: `actions.ts`
 * imports `@space/privileged`, which only exists as a real file inside the
 * Hatch environment (`server/.generated/privileged.contract`). The Bun host
 * aliases it at runtime (Bun.plugin) and the Vercel host aliases it at
 * build time — in both cases the alias must be in place BEFORE actions.ts
 * is evaluated, so this module must not import it statically.
 *
 * Env vars (see .env.example — never commit real values):
 *   TURSO_DATABASE_URL, TURSO_AUTH_TOKEN — or DATABASE_URL=file:./app.db
 *   ADMIN_EMAIL, ADMIN_PASSWORD_HASH     — owner login
 *   OTP_HMAC_SECRET (optional)           — else a per-DB secret is used
 *   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_APP_PASSWORD — OTP email
 *
 * Payment is deliberately NOT wired here: Mayank deferred payment work
 * (2026-12-01). processPayment stays in demo mode until the payment fix lands.
 */

import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import nodemailer from "nodemailer";
import type { Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";

/* ── database ───────────────────────────────────────────────────────── */

export function createDb() {
  const tursoUrl = process.env.TURSO_DATABASE_URL;
  const libsql = tursoUrl
    ? createClient({ url: tursoUrl, authToken: process.env.TURSO_AUTH_TOKEN })
    : createClient({ url: process.env.DATABASE_URL ?? "file:./app.db" });
  return drizzle(libsql, { schema });
}

export type Db = ReturnType<typeof createDb>;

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

async function sendOtpEmailViaSmtp(args: {
  to: string;
  code: string;
}): Promise<{ sent: boolean; detail: string }> {
  const t = getTransporter();
  if (!t) {
    return {
      sent: false,
      detail:
        "SMTP is not configured on this host (SMTP_HOST/SMTP_USER/SMTP_APP_PASSWORD).",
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
      detail:
        "SMTP send failed: " + (err instanceof Error ? err.message : String(err)),
    };
  }
}

/* ── action context ─────────────────────────────────────────────────── */

export function buildCtx(db: Db): Ctx {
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
        console.warn("[deploy] ctx.agent.spawnTask is not supported here; skipping.");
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

/* ── action dispatch (POST /actions) ────────────────────────────────── */

export type ActionsModuleLike = Record<
  string,
  {
    request: { parse: (v: unknown) => unknown };
    handler: (ctx: Ctx, args: never) => Promise<unknown>;
  }
>;

export async function handleActionsRequest(
  req: Request,
  db: Db,
  Actions: ActionsModuleLike,
): Promise<Response> {
  let body: { action?: string; args?: unknown } | null = null;
  try {
    body = (await req.json()) as { action?: string; args?: unknown };
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const name = body?.action;
  const action = name ? Actions[name] : undefined;
  if (!name || !action || typeof action !== "object") {
    return Response.json({ error: "Unknown action: " + String(name) }, { status: 404 });
  }
  let args: unknown;
  try {
    args = action.request.parse(body?.args ?? {});
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid request.";
    return Response.json({ error: "Invalid arguments: " + msg }, { status: 400 });
  }
  try {
    const data = await action.handler(buildCtx(db), args as never);
    return Response.json({ data });
  } catch (err) {
    // Message only — never leak a stack trace to the client.
    return Response.json(
      { error: err instanceof Error ? err.message : "Action failed." },
      { status: 500 },
    );
  }
}

/* ── migrations ────────────────────────────────────────────────────────
 *
 * Serverless hosts have no boot step, so migrations run lazily, once per
 * cold start, before the first action is dispatched (see ensureMigrated).
 * drizzle's migrator only applies migrations missing from the
 * __drizzle_migrations journal, so this is idempotent. If two cold starts
 * race, the loser logs the failure and the next request retries — the
 * request itself is NOT failed for a migration error; the action will
 * surface a DB error honestly if its tables are genuinely missing.
 *
 * The migrations folder is found by probing candidate paths: on Vercel it
 * arrives via vercel.json `includeFiles: "drizzle/**"` (repo-relative, so
 * it sits next to the function under the project root); locally it is the
 * repo's ./drizzle. `import.meta.url` is used (not Bun-only import.meta.dir)
 * so this works under plain Node too.
 */

function findMigrationsFolder(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(process.cwd(), "drizzle"),
    // Bundled Vercel function: import.meta.url is api/actions.js, so the
    // repo-root drizzle folder is ONE level up. (In the TS source this
    // file lives at server/src/, where it is TWO levels up — that is the
    // next candidate. The two differ because Bun.build relocates the
    // module into the bundle; do not "simplify" this list.)
    join(here, "..", "drizzle"),
    join(here, "..", "..", "drizzle"),
    join(here, "drizzle"),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, "meta", "_journal.json"))) return c;
  }
  return null;
}

let migratePromise: Promise<void> | null = null;

export function ensureMigrated(db: Db): Promise<void> {
  if (!migratePromise) {
    migratePromise = (async () => {
      const folder = findMigrationsFolder();
      if (!folder) {
        throw new Error(
          "Migrations folder not found (looked for drizzle/meta/_journal.json under cwd and next to the module).",
        );
      }
      await migrate(db, { migrationsFolder: folder });
    })().catch((err) => {
      console.error("[deploy] migration failed:", err instanceof Error ? err.message : err);
      // Let the next request retry instead of caching a rejection forever.
      migratePromise = null;
      throw err;
    });
  }
  return migratePromise;
}
