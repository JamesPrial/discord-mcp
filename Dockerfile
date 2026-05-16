# syntax=docker/dockerfile:1.7

# ---------- Stage 1: builder ----------
# Native deps in this project:
#   - @discordjs/opus  -> ships node-pre-gyp prebuilts; falls back to building
#                         against bundled opus source. Needs a C/C++ toolchain
#                         plus python3 for node-gyp.
#   - @snazzah/davey   -> prebuilt napi binaries (no compile in normal install).
#   - smart-whisper    -> compiles whisper.cpp via node-gyp at install time
#                         (needs python3, make, g++).
#
# Note on base image: alpine (musl + linux/arm64) fails to compile
# @discordjs/opus' bundled ARM NEON intrinsics (celt_neon_intr.c references
# celt_inner_prod_neon which is gated behind an unsupplied define). Debian
# slim builds cleanly, so we use bookworm-slim for both stages.
FROM node:22-bookworm-slim AS builder

WORKDIR /build

# Build-time native toolchain + opus / libsodium headers.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        python3 \
        make \
        g++ \
        ca-certificates \
        libopus-dev \
        libsodium-dev \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./

# Install ALL deps (dev included) so we have `tsc` available.
RUN npm ci --include=dev

COPY tsconfig.json ./
COPY src ./src

RUN npm run build

# Drop dev deps so the artefact we copy into the runtime stage is lean.
RUN npm prune --omit=dev

# ---------- Stage 2: runtime ----------
FROM node:22-bookworm-slim AS runtime

WORKDIR /app

# Runtime shared libs for native modules:
#   - libopus0       : @discordjs/opus runtime
#   - libsodium23    : @discordjs/voice encryption fallback
#   - libstdc++6 is already present in the base image.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libopus0 \
        libsodium23 \
        ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system app \
    && useradd --system --gid app --home-dir /app --shell /usr/sbin/nologin app \
    && chown app:app /app

COPY --from=builder --chown=app:app /build/package.json ./package.json
COPY --from=builder --chown=app:app /build/node_modules ./node_modules
COPY --from=builder --chown=app:app /build/dist ./dist

# smart-whisper creates its model cache under cwd at import time;
# pre-create the directory owned by app so the non-root user can write to it.
RUN mkdir -p /app/.smart-whisper/models && chown -R app:app /app/.smart-whisper

USER app

ENV NODE_ENV=production

EXPOSE 8080

ENTRYPOINT ["node", "dist/index.js"]
