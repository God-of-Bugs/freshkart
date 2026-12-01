// scripts/build-vercel-function.mjs — bundle the Vercel /actions function.
//
// Usage: bun scripts/build-vercel-function.mjs   (from the repo root)
// Output: api/actions.js (generated — gitignored, rebuilt on every deploy)
//
// Why a bundle step exists: Vercel's Node runtime cannot import
// TypeScript, cannot resolve the `@space/privileged` tsconfig-path alias
// (that file only exists inside the Hatch environment), and cannot install
// `@hatch/space-sdk` from its original `file:/opt/hatch/...` location
// (the SDK is vendored at vendor/space-sdk.tgz instead). So the function
// entry is bundled here with Bun.build (target node), which resolves the
// alias, inlines the SDK/drizzle/zod/nodemailer code, and emits a single
// plain-JS file Vercel can run under Node.
//
// Everything bundled is Node-compatible: server/src/* uses no Bun APIs
// (verified by grep — Bun.* appears only in server/standalone.ts and the
// build scripts), and @hatch/space-sdk's dist has no Bun imports.
// @libsql/client's native binding (linux-x64-gnu/index.node) is left as a
// runtime require from node_modules — it is only needed for local
// file: SQLite URLs; Turso (remote) connections use plain HTTP/WS.

import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Same alias as server/standalone.ts uses at runtime via Bun.plugin:
// "@space/privileged" -> the contract definitions in src/privileged.ts.
// Only the contract descriptors are used; the Gmail-CLI handler code in
// that file is never called on the deploy host (deploy-core's
// executePrivileged sends OTP email over SMTP instead).
const privilegedAlias = {
  name: "freshkart-space-privileged-alias",
  setup(build) {
    build.onResolve({ filter: /^@space\/privileged$/ }, () => ({
      path: join(ROOT, "server", "src", "privileged.ts"),
    }));
  },
};

const result = await Bun.build({
  entrypoints: [join(ROOT, "api", "actions.entry.ts")],
  outdir: join(ROOT, "api"),
  target: "node",
  format: "esm",
  minify: true,
  naming: { entry: "actions.js" },
  plugins: [privilegedAlias],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("vercel function bundle failed; see logged diagnostics");
}

console.log("vercel function bundle OK -> api/actions.js");
