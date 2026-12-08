# syntax=docker/dockerfile:1.7
# Worker image (cron jobs, outbox delivery, PDFs later). Build context = repo root.
# Same approach as the api image: tsx at runtime. The worker imports @bm/api (config, logger, services), so the
# generated Prisma client has to be copied into that workspace copy as well.
FROM node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS base
ENV PNPM_HOME=/pnpm CI=true
ENV PATH=$PNPM_HOME:$PATH
# OpenSSL in the shared base too, so pnpm install / prisma generate fetch the openssl-3.0.x engines the runtime detects.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile --filter @bm/worker...
RUN pnpm --filter @bm/worker deploy --prod --legacy --ignore-scripts /out \
 && cp -r apps/api/src/generated "$(readlink -f /out/node_modules/@bm/api)/src/generated"

FROM node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d AS runtime
# App code stays root-owned (read-only for the node user). Prisma needs OpenSSL to pick the right engine.
# PDFs (receipts, statements, settlements) are rendered by headless Chrome. Puppeteer's own download is skipped (the build
# runs with --ignore-scripts and the image should not fetch a browser at runtime); Debian's chromium is used instead.
# fonts-noto-core has the Bengali script, so Bangla text and the taka sign render instead of empty boxes; fonts-liberation
# is the Latin fallback. The container stays non-root (USER node below); see apps/worker/src/pdf/launchOptions.ts for the
# sandbox decision.
RUN apt-get update  && apt-get install -y --no-install-recommends     openssl     chromium     fonts-noto-core     fonts-liberation  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production     PUPPETEER_SKIP_DOWNLOAD=1     PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
WORKDIR /app
COPY --from=build /out /app
USER node
# The worker has no HTTP port; "healthy" means the process is alive (it exits on any fatal boot error).
CMD ["node", "--import", "tsx", "src/index.ts"]
