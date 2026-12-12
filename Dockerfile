FROM node:26-trixie-slim AS build-base

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

FROM build-base AS build
RUN npm ci
COPY tsconfig.base.json ./
COPY apps/ apps/
COPY packages/ packages/
RUN npm run build

FROM build-base AS production-dependencies
RUN npm ci --omit=dev --workspace @postfuchs/server

FROM node:26-trixie-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    POSTFUCHS_HOST=0.0.0.0 \
    POSTFUCHS_PORT=3000 \
    POSTFUCHS_SFTP_PORT=2222 \
    POSTFUCHS_SCAN_DIR=/data/scan \
    POSTFUCHS_SCAN_PRIVATE_DIR=/data/scan-privat \
    POSTFUCHS_ARCHIVE_DIR=/data/archiv \
    POSTFUCHS_DATA_DIR=/data/db

# tzdata: TZ from docker-compose.yml for logs and helper programs (#84).
# smbclient: backup to a Windows share of the NAS (#219).
# PostFuchs itself counts days with the time zone data built into Node.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ocrmypdf tesseract-ocr-deu tesseract-ocr-eng poppler-utils smbclient tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node /data/scan /data/scan-privat /data/archiv /data/db

COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/apps/server/ ./apps/server/
COPY --from=production-dependencies /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/drizzle ./apps/server/drizzle
COPY --from=build /app/apps/web/dist ./apps/web/dist
# Include the project license and the changes shipped with this build.
COPY LICENSE CHANGELOG.md ./

ARG POSTFUCHS_SOURCE_URL=https://github.com/FrankMudhenn/postfuchs
ENV POSTFUCHS_SOURCE_URL=${POSTFUCHS_SOURCE_URL}
LABEL org.opencontainers.image.source="https://github.com/FrankMudhenn/postfuchs" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"

USER node
EXPOSE 3000 2222
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.POSTFUCHS_PORT || '3000') + '/api/status').then(async r => { if (!r.ok || (await r.json()).status !== 'ok') process.exitCode = 1 }).catch(() => { process.exitCode = 1 })"]
CMD ["node", "apps/server/dist/index.js"]
