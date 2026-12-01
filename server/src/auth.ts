/**
 * server/src/auth.ts — NEW FILE (FreshKart backend security fix, 2026-12-01)
 *
 * Owner-only admin auth + server-side customer sessions + strong OTP hashing.
 *
 * PLACEMENT ON APPLY: copy this file to `server/src/auth.ts` and import it
 * from `server/src/actions.ts` (see FIX_SPEC.md). It needs the four new
 * tables from `server/schema-additions.ts` (sessions, admin_sessions,
 * otp_requests, app_meta) and migration `drizzle/0005_*.sql`.
 *
 * DESIGN RULES (these are the fixes for audit findings S4, S6, M1, M2, L1):
 * - Nothing the client sends is ever trusted as identity. Every user-scoped
 *   call resolves identity from a server-issued session token
 *   (`requireSession`); every admin call requires the platform owner
 *   (`ctx.viewer?.isOwner`) or a valid admin session (`requireAdmin`).
 * - Session/admin tokens are 256-bit CSPRNG values, stored only as SHA-256
 *   hashes. The raw token is shown to the caller exactly once, at issue.
 * - Admin credentials live ONLY in env vars (ADMIN_EMAIL,
 *   ADMIN_PASSWORD_HASH). No password or secret is ever hardcoded here.
 *   The hash format is `scrypt:<saltHex>:<hashHex>`; generate it with
 *   `scripts/gen-admin-hash.mjs`. Never log it, never return it.
 * - OTP codes are CSPRNG 6-digit values, hashed with HMAC-SHA-256 under a
 *   server-side secret (env OTP_HMAC_SECRET, else a per-database secret
 *   persisted in app_meta). The old DJB2 `hashPw` is deleted, not reused.
 * - OTP requests are rate-limited (3/hour per email, 45 s minimum gap) and
 *   failed verify attempts are counted across ALL live codes for the email.
 * - Payment code is deliberately NOT touched here (Mayank deferred payment
 *   work on 2026-12-01). Nothing in this file deals with payments.
 */

import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { and, desc, eq, gt, lt } from "drizzle-orm";
import type { Ctx } from "@hatch/space-sdk";
import * as schema from "./schema";

/** scrypt with explicit options (promisify() only exposes the 3-arg overload). */
function scryptAsync(password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export const CUSTOMER_SESSION_DAYS = 30;
export const ADMIN_SESSION_HOURS = 12;
export const OTP_MAX_PER_HOUR = 3;
export const OTP_MIN_GAP_SECONDS = 45;
export const OTP_MAX_ATTEMPTS_PER_EMAIL = 5;

/* ── tokens ─────────────────────────────────────────────────────────── */

/** A fresh 256-bit bearer token. Returned to the caller exactly once. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Only the hash is ever stored. */
export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function hashEqHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/* ── customer sessions ──────────────────────────────────────────────── */

export type SessionIdentity =
  | { kind: "user"; userId: number; key: string }
  | { kind: "guest"; guestKey: string; key: string };

/** Guest keys are unguessable now (was: 8 chars from Math.random). */
export function newGuestKey(): string {
  return "guest:" + randomBytes(16).toString("hex");
}

export async function createSession(
  ctx: Ctx,
  opts: { userId?: number; guestKey?: string },
): Promise<string> {
  const token = newToken();
  const db = ctx.db<typeof schema>();
  await db.insert(schema.sessions).values({
    tokenHash: tokenHash(token),
    userId: opts.userId ?? null,
    guestKey: opts.guestKey ?? "",
    kind: opts.userId ? "user" : "guest",
    expiresAt: new Date(Date.now() + CUSTOMER_SESSION_DAYS * 24 * 60 * 60 * 1000),
  });
  return token;
}

/** Resolve a bearer token to the identity it was issued for, or null. */
export async function resolveSession(
  ctx: Ctx,
  token: string | undefined | null,
): Promise<SessionIdentity | null> {
  if (!token) return null;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.tokenHash, tokenHash(token)))
    .limit(1);
  const s = rows[0];
  if (!s || s.expiresAt.getTime() < Date.now()) return null;
  // Sliding expiry: 30 days from last use.
  await db
    .update(schema.sessions)
    .set({ expiresAt: new Date(Date.now() + CUSTOMER_SESSION_DAYS * 24 * 60 * 60 * 1000) })
    .where(eq(schema.sessions.id, s.id));
  if (s.kind === "user" && s.userId) {
    return { kind: "user", userId: s.userId, key: "user:" + s.userId };
  }
  return { kind: "guest", guestKey: s.guestKey, key: s.guestKey };
}

/** Throws when the token is missing, unknown or expired. */
export async function requireSession(
  ctx: Ctx,
  token: string | undefined | null,
): Promise<SessionIdentity> {
  const ident = await resolveSession(ctx, token);
  if (!ident) throw new Error("Your session has expired. Please sign in again.");
  return ident;
}

export async function revokeSession(ctx: Ctx, token: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash(token)));
}

/* ── admin auth ─────────────────────────────────────────────────────── */

/**
 * Admin credentials come ONLY from env vars. In the Hatch-hosted app the
 * platform owner check (`ctx.viewer?.isOwner`) is the primary path; the
 * env-credential path is what the standalone deploy uses (see DEPLOY_PLAN).
 */
export function adminCredentialsConfigured(): boolean {
  return Boolean(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD_HASH);
}

/** Verify a password against `scrypt:<saltHex>:<hashHex>` (N=16384, r=8, p=1). */
export async function verifyAdminPassword(password: string): Promise<boolean> {
  const stored = process.env.ADMIN_PASSWORD_HASH ?? "";
  const parts = stored.split(":");
  if (parts[0] !== "scrypt" || !parts[1] || !parts[2]) return false;
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  const derived = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export async function createAdminSession(ctx: Ctx, email: string): Promise<string> {
  const token = newToken();
  const db = ctx.db<typeof schema>();
  await db.insert(schema.adminSessions).values({
    tokenHash: tokenHash(token),
    email,
    expiresAt: new Date(Date.now() + ADMIN_SESSION_HOURS * 60 * 60 * 1000),
  });
  return token;
}

export async function verifyAdminSession(
  ctx: Ctx,
  token: string | undefined | null,
): Promise<boolean> {
  if (!token) return false;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.adminSessions)
    .where(eq(schema.adminSessions.tokenHash, tokenHash(token)))
    .limit(1);
  const s = rows[0];
  if (!s) return false;
  if (s.expiresAt.getTime() < Date.now()) {
    await db.delete(schema.adminSessions).where(eq(schema.adminSessions.id, s.id));
    return false;
  }
  return true;
}

export async function revokeAdminSession(ctx: Ctx, token: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.delete(schema.adminSessions).where(eq(schema.adminSessions.tokenHash, tokenHash(token)));
}

/**
 * Gate for every admin action. Path 1: the platform already verified the
 * caller is the space owner. Path 2: a valid admin session from adminLogin
 * (standalone deploy). Anything else throws — the handler never runs.
 */
export async function requireAdmin(ctx: Ctx, adminToken?: string | null): Promise<void> {
  if (ctx.viewer?.isOwner) return;
  if (adminToken && (await verifyAdminSession(ctx, adminToken))) return;
  throw new Error("Admin sign-in required.");
}

/* ── OTP: strong code + hash + rate limits ──────────────────────────── */

/** CSPRNG 6-digit code (was: Math.random). */
export function generateOtpCode(): string {
  return String(randomInt(100000, 1000000));
}

/**
 * HMAC secret for OTP hashes. Env OTP_HMAC_SECRET wins; otherwise a
 * per-database secret is created once and persisted in app_meta, so it
 * survives restarts without ever living in code.
 */
export async function getOtpSecret(ctx: Ctx): Promise<string> {
  const envSecret = process.env.OTP_HMAC_SECRET;
  if (envSecret && envSecret.length >= 16) return envSecret;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.appMeta)
    .where(eq(schema.appMeta.key, "otp_hmac_secret"))
    .limit(1);
  if (rows[0]) return rows[0].value;
  const secret = randomBytes(32).toString("hex");
  try {
    await db.insert(schema.appMeta).values({ key: "otp_hmac_secret", value: secret });
  } catch {
    const again = await db
      .select()
      .from(schema.appMeta)
      .where(eq(schema.appMeta.key, "otp_hmac_secret"))
      .limit(1);
    if (again[0]) return again[0].value;
    throw new Error("Could not initialise the OTP secret.");
  }
  return secret;
}

/** HMAC-SHA-256 of the code. Replaces the old 32-bit DJB2 `hashPw`. */
export async function hashOtpCode(ctx: Ctx, code: string): Promise<string> {
  const secret = await getOtpSecret(ctx);
  return "hmac-sha256:" + createHmac("sha256", secret).update("otp:" + code).digest("hex");
}

export async function otpCodeMatches(ctx: Ctx, code: string, storedHash: string): Promise<boolean> {
  const fresh = await hashOtpCode(ctx, code);
  return hashEqHex(fresh.replace("hmac-sha256:", ""), storedHash.replace("hmac-sha256:", ""));
}

/** 3 codes/hour per email + 45 s minimum gap. Prunes rows older than an hour. */
export async function checkOtpRateLimit(
  ctx: Ctx,
  email: string,
): Promise<{ allowed: boolean; message: string }> {
  const db = ctx.db<typeof schema>();
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const recent = await db
    .select({ id: schema.otpRequests.id })
    .from(schema.otpRequests)
    .where(and(eq(schema.otpRequests.email, email), gt(schema.otpRequests.createdAt, hourAgo)));
  if (recent.length >= OTP_MAX_PER_HOUR) {
    return {
      allowed: false,
      message: "Too many codes requested for this email. Please try again in an hour.",
    };
  }
  await db.delete(schema.otpRequests).where(lt(schema.otpRequests.createdAt, hourAgo));
  const latest = await db
    .select()
    .from(schema.otpCodes)
    .where(eq(schema.otpCodes.email, email))
    .orderBy(desc(schema.otpCodes.createdAt))
    .limit(1);
  if (latest[0] && Date.now() - latest[0].createdAt.getTime() < OTP_MIN_GAP_SECONDS * 1000) {
    return { allowed: false, message: "Please wait a few seconds before requesting another code." };
  }
  return { allowed: true, message: "" };
}

export async function recordOtpRequest(ctx: Ctx, email: string): Promise<void> {
  await ctx.db<typeof schema>().insert(schema.otpRequests).values({ email });
}

/**
 * Count a failed verify attempt against ALL live codes for the email
 * (fixes L1: the old code only counted the latest code). Returns true when
 * the email is now locked out — all its codes are deleted.
 */
export async function registerFailedOtpAttempt(ctx: Ctx, email: string): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const nowMs = Date.now();
  const rows = await db.select().from(schema.otpCodes).where(eq(schema.otpCodes.email, email));
  const active = rows.filter((r) => r.expiresAt.getTime() >= nowMs);
  for (const r of active) {
    await db
      .update(schema.otpCodes)
      .set({ attempts: r.attempts + 1 })
      .where(eq(schema.otpCodes.id, r.id));
  }
  const total = active.reduce((s, r) => s + r.attempts + 1, 0);
  if (total >= OTP_MAX_ATTEMPTS_PER_EMAIL) {
    await db.delete(schema.otpCodes).where(eq(schema.otpCodes.email, email));
    return true;
  }
  return false;
}
