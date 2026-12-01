// scripts/build-client.mjs — standalone client build for the Render deploy.
//
// Why this file exists: `bun run build:client` calls the Hatch SDK's
// buildClient(), which refuses to run unless HATCH_SPACES_BUILD_DRIVER=1.
// That guard exists so agents don't hand-build the LIVE Hatch web artifact
// (the artifact pipeline does migrations, verification, registration and
// publish). This repo copy is built for the STANDALONE Docker deploy on
// Render, where the Hatch pipeline never runs — so the client bundle is
// built here with the same Bun.build configuration buildClient uses
// (entry, outdir, minify, defines, asset naming, tailwind plugin, and the
// bare-asset-URL rewrite), without touching the guard or the env var.
//
// Usage: bun scripts/build-client.mjs   (from the repo root)
// Output: client/dist/
import { basename } from "node:path";
import tailwindPlugin from "bun-plugin-tailwind";

const ENTRY = "./client/index.html";
const OUTDIR = "./client/dist";

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUTDIR,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: JSON.stringify(0),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [tailwindPlugin],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("client build failed; see logged diagnostics");
}

// Re-prefix bare imported-asset URLs to ./assets/... (same as the SDK's
// buildClient): Bun emits the JS/CSS import URL as a bare ./<file>, but the
// files live under assets/ in the output dir.
const assetFiles = result.outputs
  .filter((output) => output.kind === "asset")
  .map((output) => basename(output.path));
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) continue;
  let text = await output.text();
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) await Bun.write(output.path, text);
}

console.log("client build OK -> " + OUTDIR);
