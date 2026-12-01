# FreshKart standalone deploy — Dockerfile (Render free tier, Bun)
#
# Build:  bun install + client bundle. No `bun run build:server` is needed:
# server/standalone.ts loads server/src/actions.ts directly under Bun (with a
# module alias for @space/privileged — see standalone.ts header), so the
# Hatch-only `.generated/privileged.contract` file is never required.
#
# The client is built with scripts/build-client.mjs (same Bun.build config
# as the Hatch SDK's buildClient). `bun run build:client` cannot be used
# here: the SDK refuses to run outside the Hatch artifact pipeline
# (HATCH_SPACES_BUILD_DRIVER guard), and that pipeline never runs for this
# standalone Docker deploy.
#
# Runtime: Bun serves the client + POST /actions, with SQLite on Turso
# (libsql) so data survives restarts. Render's own disk is ephemeral, so the
# DB must NOT live on it — see DEPLOY_PLAN.md.

FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY client ./client
COPY server ./server
COPY scripts ./scripts
COPY drizzle ./drizzle
COPY robots.txt sitemap.xml ./
RUN bun install --frozen-lockfile
RUN bun scripts/build-client.mjs

FROM oven/bun:1
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/bun.lock ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/client/dist ./client/dist
COPY --from=build /app/server ./server
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/robots.txt /app/sitemap.xml ./
EXPOSE 3000
CMD ["bun", "server/standalone.ts"]
