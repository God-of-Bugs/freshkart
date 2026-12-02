/**
 * api/actions.entry.ts — Vercel Serverless Function entry (SOURCE).
 *
 * This file is NOT deployed directly. The build step
 * (`bun run build:vercel` → scripts/build-vercel-function.mjs) bundles it
 * with Bun.build (target node) into `api/actions.js`, resolving the
 * `@space/privileged` import at build time — Vercel's Node runtime cannot
 * resolve that alias itself, and the file it points to in the Hatch
 * environment (`server/.generated/privileged.contract`) does not exist
 * outside Hatch.
 *
 * Runtime: plain Node (Vercel default runtime). No Bun APIs are used here or
 * in anything it imports — the deploy logic lives in
 * `server/src/deploy-core.ts` (DB, SMTP OTP email, action context,
 * dispatch, lazy migrations).
 *
 * Behavior is identical to server/standalone.ts: same actions, same
 * sessions/admin/OTP hardening, same `{action, args}` → `{data}` /
 * `{error}` JSON envelope. The client keeps calling same-origin /actions
 * (vercel.json rewrites /actions → /api/actions).
 *
 * Migrations: serverless has no boot step, so the first request of a cold
 * start runs drizzle migrations lazily (once per instance) via
 * deploy-core.ensureMigrated. The drizzle folder is shipped into the
 * function with vercel.json `includeFiles: "drizzle/**"`.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { Actions } from "../server/src/actions";
import {
  createDb,
  ensureMigrated,
  handleActionsRequest,
} from "../server/src/deploy-core";

const db = createDb();

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed." }));
      return;
    }

    // Cold start: apply any pending drizzle migrations once, then dispatch.
    // If migration fails, the request still runs so the action can report
    // the real DB error instead of a generic 500.
    try {
      await ensureMigrated(db);
    } catch (err) {
      console.error(
        "[vercel] migration failed, continuing anyway:",
        err instanceof Error ? err.message : err,
      );
    }

    const raw = await readBody(req);
    const webReq = new Request("http://localhost/actions", {
      method: "POST",
      headers: { "content-type": req.headers["content-type"] ?? "application/json" },
      body: raw.length > 0 ? raw : undefined,
    });

    const webRes = await handleActionsRequest(webReq, db, Actions);
    const text = await webRes.text();
    res.writeHead(webRes.status, { "content-type": "application/json" });
    res.end(text);
  } catch (err) {
    console.error("[vercel] actions handler failed:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "application/json" });
    }
    res.end(JSON.stringify({ error: "Action failed." }));
  }
}
