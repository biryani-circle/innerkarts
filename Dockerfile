# ---- 1. Build the server ----
# The toolchain the game is developed with. Any version from the workspace's
# rust-version (1.85) on builds it. bookworm matches the runtime image's C library.
FROM rust:1.97.1-slim-bookworm AS build
WORKDIR /src

# First only the manifests, with empty sources in place of the real ones. This layer
# holds every compiled dependency and is reused until a manifest or Cargo.lock changes.
COPY Cargo.toml Cargo.lock ./
COPY sim/Cargo.toml sim/Cargo.toml
COPY server/Cargo.toml server/Cargo.toml
RUN mkdir -p sim/src server/src \
 && echo '//! Stands in for the real crate while the dependencies build.' > sim/src/lib.rs \
 && echo 'fn main() {}' > server/src/main.rs \
 && cargo build --release --locked -p innerkarts-server --bin innerkarts-server

# Then the real sources. sim/data is compiled into the binary (include_str!).
# COPY keeps each file's own date, which can be older than the placeholder build, and
# Cargo goes by dates: touching the two crate roots makes it build both crates again.
COPY sim/src sim/src
COPY sim/data sim/data
COPY server/src server/src
RUN touch sim/src/lib.rs server/src/main.rs \
 && cargo build --release --locked -p innerkarts-server --bin innerkarts-server

# ---- 2. Fetch three.js ----
# The one thing the browser needs from npm. Node itself does not go into the image.
FROM node:22-alpine AS vendor
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# ---- 3. The image that runs ----
# The binary needs the C library and libgcc and nothing else: no TLS library, no shell.
# This image has exactly those, and runs as the unprivileged user "nonroot" (65532).
FROM gcr.io/distroless/cc-debian12:nonroot
WORKDIR /app
COPY --from=build /src/target/release/innerkarts-server /usr/local/bin/innerkarts-server
# What the server hands to browsers: / from public, /shared from shared and /vendor
# from node_modules/three/build, all looked up under STATIC_DIR.
COPY public public
COPY shared shared
COPY --from=vendor /src/node_modules/three/build node_modules/three/build
ENV STATIC_DIR=/app
# The server listens on 0.0.0.0:$PORT. A platform that sets PORT itself wins over this.
ENV PORT=3000
EXPOSE 3000
# No HEALTHCHECK: the image has no shell or curl to run one with. Point the platform's
# own check at GET /health. The exec form makes the server process 1, so it receives
# SIGTERM itself and closes its matches in order.
CMD ["/usr/local/bin/innerkarts-server"]
