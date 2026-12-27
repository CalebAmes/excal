# Self-hosted Excalidraw: the web app and the board API/database in one image.
# Build & run with docker compose (see docker-compose.yml and HOW-IT-WORKS.md).
#
# The web app is built in stage 1 by default. Building it takes several GB of
# memory, so a small server can instead get it ready-made: build it elsewhere
# with `yarn build:app:docker` (it is the same on every platform) and pass
# `--build-arg WEB=prebuilt`; the image then copies excalidraw-app/build from
# the build context. deploy/deploy.sh does that.
ARG WEB=source

# ---- 1. the web app, built from source --------------------------------------
FROM node:22-bookworm AS web-source

WORKDIR /opt/node_app

COPY . .

# do not ignore optional dependencies:
# Error: Cannot find module @rollup/rollup-linux-x64-gnu
RUN yarn --frozen-lockfile --network-timeout 600000

ARG NODE_ENV=production

RUN yarn build:app:docker

# ---- 1, alternatively: the web app, built beforehand -------------------------
FROM scratch AS web-prebuilt
COPY excalidraw-app/build /opt/node_app/excalidraw-app/build

FROM web-${WEB} AS web

# ---- 2. server dependencies -------------------------------------------------
FROM node:22-alpine AS server-deps

WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

# ---- 3. runtime -------------------------------------------------------------
# Node >= 22.18 runs the server's TypeScript directly and has built-in SQLite.
FROM node:22-alpine

ARG REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/CalebAmes/excal" \
      org.opencontainers.image.revision="$REVISION"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DB_PATH=/data/excalidraw.db \
    STATIC_DIR=/app/web

WORKDIR /app/server
COPY --from=server-deps /app/server/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src
COPY --from=web /opt/node_app/excalidraw-app/build /app/web

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3001

HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1:3001/api/health || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.ts"]
