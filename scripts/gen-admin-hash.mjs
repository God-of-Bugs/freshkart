#!/usr/bin/env node
/**
 * scripts/gen-admin-hash.mjs — generate ADMIN_PASSWORD_HASH for the owner login.
 *
 * Usage:  node scripts/gen-admin-hash.mjs
 * It prompts for the password (typed input is not echoed back by most
 * terminals when pasted, but it IS visible while you type — run it in a
 * private terminal), prints one line:
 *   scrypt:<saltHex>:<hashHex>
 * Paste that whole line as the ADMIN_PASSWORD_HASH env var on the host
 * (Render dashboard). Never commit the output, never paste it in chat.
 *
 * Parameters: scrypt N=16384, r=8, p=1, 64-byte key — must match
 * verifyAdminPassword() in server/src/auth.ts.
 */
import { randomBytes, scrypt } from "node:crypto";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const question = (q) => new Promise((resolve) => rl.question(q, resolve));

const password = await question("Owner admin password (min 12 characters): ");
rl.close();
if (!password || password.length < 12) {
  console.error("Password must be at least 12 characters.");
  process.exit(1);
}
const salt = randomBytes(16);
const hash = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1 });
console.log(`scrypt:${salt.toString("hex")}:${hash.toString("hex")}`);
console.log("Set this as ADMIN_PASSWORD_HASH. Do not share or commit it.");
