# syntax=docker/dockerfile:1
# TallyBridge cloud. Build:  docker build -t tallybridge-cloud .
# Behind a proxy that inspects TLS, pass its CA (used only while installing, never kept):
#   docker build --secret id=ca,src=/path/to/ca.crt -t tallybridge-cloud .
# Run with PostgreSQL: see docker-compose.yml and docs/DEPLOY.md
FROM node:22-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    pnpm install --frozen-lockfile \
    && node scripts/build-cloud.mjs \
    && pnpm --filter @tally-bridge/cloud deploy --prod --legacy /out

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=8787
WORKDIR /app
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /src/dist/cloud/ ./
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "server.mjs"]
