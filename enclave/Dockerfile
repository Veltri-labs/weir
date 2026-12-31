# The sealed image's contents. Bases are pinned by digest (pulled 2026-12-30, arm64), so the same
# code always gives the same image, and so the same fingerprint.
FROM rust:1.93-slim-bookworm@sha256:5b9332190bb3b9ece73b810cd1f1e9f06343b294ce184bcb067f0747d7d333ea AS helper
WORKDIR /src
COPY enclave/helper/Cargo.toml enclave/helper/Cargo.lock ./
COPY enclave/helper/src ./src
RUN cargo test --release --locked && cargo build --release --locked

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS bundle
WORKDIR /src
RUN npm install -g pnpm@10.7.1
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY shared ./shared
COPY server ./server
COPY src/brand ./src/brand
COPY enclave ./enclave
# Empty for the real bot. Set only to build a test image.
ARG WEIR_BOT_ID=
ARG WEIR_SITE=
RUN node enclave/build.mjs /bot.mjs

FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
COPY --from=helper /src/target/release/weir-helper /weir-helper
COPY --from=bundle /bot.mjs /app/bot.mjs
ENTRYPOINT []
CMD ["/weir-helper"]
