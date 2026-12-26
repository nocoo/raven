FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS bun
FROM node:26.15.1-trixie-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b AS build

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app

COPY package.json bun.lock .npmrc tsconfig.json ./
COPY packages/proxy/package.json packages/proxy/package.json
COPY packages/dashboard/package.json packages/dashboard/package.json
COPY packages/tui/package.json packages/tui/package.json
ARG BUN_CONFIG_REGISTRY
RUN --mount=type=cache,id=raven-bun-cache,target=/root/.bun/install/cache \
    if [ -n "$BUN_CONFIG_REGISTRY" ]; then export BUN_CONFIG_REGISTRY; fi; \
    HUSKY=0 bun install --frozen-lockfile && \
    if [ -n "$BUN_CONFIG_REGISTRY" ]; then ! grep -F "$BUN_CONFIG_REGISTRY" bun.lock; fi

COPY packages/proxy/src packages/proxy/src
COPY packages/dashboard/src packages/dashboard/src
COPY packages/dashboard/public packages/dashboard/public
COPY packages/dashboard/next.config.ts packages/dashboard/postcss.config.mjs packages/dashboard/tsconfig.json packages/dashboard/
COPY scripts/container-entrypoint.ts scripts/container-entrypoint.ts

ENV NEXT_TELEMETRY_DISABLED=1 \
    RAVEN_NEXT_STANDALONE=1
RUN cd packages/dashboard && \
    node node_modules/next/dist/bin/next build

RUN VERSION="$(bun -e 'console.log(JSON.stringify(require("./package.json").version))')" && \
    bun build --compile --aot --trim \
      --feature=RAVEN_NO_TUI \
      --feature=RAVEN_CONTAINER_AOT \
      --disallow-code-generation-from-strings=strict \
      --no-compile-autoload-dotenv \
      --no-compile-autoload-bunfig \
      --define "RAVEN_BUILD_VERSION:${VERSION}" \
      scripts/container-entrypoint.ts \
      --outfile /app/raven && \
    test -f /app/packages/dashboard/.next/server/app-paths-manifest.json && \
    mkdir -p /var/lib/raven/config /var/lib/raven/data /home/node /runtime-libs && \
    cp -a /lib/*-linux-gnu/libatomic.so.1* /runtime-libs/ && \
    chown -R 1000:1000 /var/lib/raven /home/node && \
    chmod 700 /var/lib/raven /var/lib/raven/config /var/lib/raven/data

FROM scratch AS route-manifest
COPY --from=build /app/packages/dashboard/.next/server/app-paths-manifest.json /app-paths-manifest.json

FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    LD_LIBRARY_PATH=/usr/local/lib \
    HOME=/home/node \
    RAVEN_CONFIG_DIR=/var/lib/raven/config \
    RAVEN_DATA_DIR=/var/lib/raven/data \
    RAVEN_NO_TUI=1

COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /runtime-libs/ /usr/local/lib/
COPY --from=build --chown=1000:1000 /home/node /home/node
COPY --from=build --chown=1000:1000 /var/lib/raven /var/lib/raven
COPY --from=build --chown=1000:1000 /app/raven /app/raven
COPY --from=build --chown=1000:1000 /app/packages/dashboard/.next/standalone /app/dashboard
COPY --from=build --chown=1000:1000 /app/packages/dashboard/.next/static /app/dashboard/packages/dashboard/.next/static
COPY --from=build --chown=1000:1000 /app/packages/dashboard/public /app/dashboard/packages/dashboard/public

USER 1000:1000
EXPOSE 7023 7024
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD ["/app/raven", "--healthcheck"]

ENTRYPOINT ["/app/raven"]
