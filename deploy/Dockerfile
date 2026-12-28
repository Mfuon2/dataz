# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# Release builds can override this context with the stamped version files.
# Local and development builds use the checked-in metadata.
FROM scratch AS release_metadata
COPY package.json Cargo.lock /
COPY crates/dataz-web/Cargo.toml /crates/dataz-web/
COPY src-tauri/Cargo.toml src-tauri/tauri.conf.json /src-tauri/

# Stage 1: Build frontend (native, no emulation)
FROM --platform=$BUILDPLATFORM node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS frontend_dependencies
WORKDIR /app
ADD --checksum=sha256:c729f6538e005d234889910466fd1c4c44affb0b28ea86d93fcf88aa1aefa694 https://registry.npmjs.org/pnpm/-/pnpm-10.34.7.tgz /tmp/pnpm.tgz
RUN npm i -g --ignore-scripts /tmp/pnpm.tgz && rm /tmp/pnpm.tgz
# Keep the workspace package available because Vite resolves it directly from source.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# pnpm applies the SQL parser patch while installing dependencies.
COPY patches/ patches/
COPY packages/mongo-shell/ packages/mongo-shell/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
FROM frontend_dependencies AS frontend
COPY apps/desktop/ apps/desktop/
# The vite connection-types plugin runs scripts/sync-connection-types.mjs during
# `pnpm build`, which reads plugins/connection-types + plugins/dialects and
# regenerates the manifest and generated TS types in place.
COPY scripts/ scripts/
COPY plugins/ plugins/
COPY crates/dataz-core/assets/database-drivers.manifest.json crates/dataz-core/assets/database-drivers.manifest.json
COPY --from=release_metadata /package.json ./package.json
RUN pnpm build

# Stage 2: Cross-compile Rust backend for the requested platform (native, no emulation)
FROM --platform=$BUILDPLATFORM rust:1-bookworm@sha256:e8e9a26557403bec5a37ba8b0c3f57ec0992f984ade7dee820071ab418a86b85 AS backend_dependencies
ARG TARGETARCH
ARG CARGO_BUILD_JOBS
# Use a lower-memory release profile for the container's Rust build.
ENV CARGO_PROFILE_RELEASE_LTO=off \
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
WORKDIR /app
COPY deploy/ziglang.requirements.txt /tmp/ziglang.requirements.txt
RUN dpkg --add-architecture arm64 \
    && apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake pkg-config perl python3-pip gcc-aarch64-linux-gnu \
    libfontconfig-dev:arm64 libfreetype-dev:arm64 \
    && pip3 install --break-system-packages --only-binary=:all: --require-hashes -r /tmp/ziglang.requirements.txt \
    && cargo install --locked cargo-zigbuild --version 0.23.0 \
    && rustup target add x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu \
    && rm -rf /var/lib/apt/lists/*

# Copy dependency manifests only and create dummy sources to pre-compile dependencies.
# BuildKit keys this layer on the checked-in dependency files and target.
COPY Cargo.toml Cargo.lock ./
COPY crates/dataz-core/Cargo.toml crates/dataz-core/
COPY crates/dataz-platform/Cargo.toml crates/dataz-platform/
COPY crates/dataz-types/Cargo.toml crates/dataz-types/
COPY crates/dataz-sql/Cargo.toml crates/dataz-sql/
COPY crates/dataz-sql-core/Cargo.toml crates/dataz-sql-core/
COPY crates/dataz-sql-data/Cargo.toml crates/dataz-sql-data/
COPY crates/dataz-sql-dialect/Cargo.toml crates/dataz-sql-dialect/
COPY crates/dataz-sql-schema/Cargo.toml crates/dataz-sql-schema/
COPY crates/dataz-formats/Cargo.toml crates/dataz-formats/
COPY crates/dataz-ai-provider/Cargo.toml crates/dataz-ai-provider/
COPY crates/dataz-plugin-runtime/Cargo.toml crates/dataz-plugin-runtime/
COPY crates/dataz-driver-agent/Cargo.toml crates/dataz-driver-agent/
COPY crates/dataz-driver-support/Cargo.toml crates/dataz-driver-support/
COPY crates/dataz-driver-elasticsearch/Cargo.toml crates/dataz-driver-elasticsearch/
COPY crates/dataz-driver-mongodb/Cargo.toml crates/dataz-driver-mongodb/
COPY crates/dataz-driver-mysql/Cargo.toml crates/dataz-driver-mysql/
COPY crates/dataz-driver-postgres/Cargo.toml crates/dataz-driver-postgres/
COPY crates/dataz-driver-redis/Cargo.toml crates/dataz-driver-redis/
COPY crates/dataz-driver-sqlserver/Cargo.toml crates/dataz-driver-sqlserver/
COPY crates/dataz-drivers/Cargo.toml crates/dataz-drivers/
COPY crates/dataz-sqlite-worker/Cargo.toml crates/dataz-sqlite-worker/
COPY crates/dataz-web/Cargo.toml crates/dataz-web/
COPY crates/dataz-mcp/Cargo.toml crates/dataz-mcp/
COPY crates/dataz-cli/Cargo.toml crates/dataz-cli/
COPY crates/dataz-tauri-consul/Cargo.toml crates/dataz-tauri-consul/
COPY crates/dataz-tauri-schema/Cargo.toml crates/dataz-tauri-schema/
COPY src-tauri/Cargo.toml src-tauri/
# Copy every vendored crate: root Cargo.toml [patch.crates-io] points at
# vendor/{ctor,rumqttc,dirs-sys,pageant,wry}; omitting any breaks the offline build.
COPY vendor/ vendor/
RUN for crate in dataz-platform dataz-types dataz-sql dataz-sql-core dataz-sql-data dataz-sql-dialect dataz-sql-schema \
      dataz-formats dataz-ai-provider dataz-plugin-runtime dataz-driver-agent dataz-driver-support \
      dataz-driver-elasticsearch dataz-driver-mongodb dataz-driver-mysql dataz-driver-postgres \
      dataz-driver-redis dataz-driver-sqlserver dataz-drivers dataz-sqlite-worker dataz-tauri-consul dataz-tauri-schema; do \
      mkdir -p "crates/$crate/src" && printf "" > "crates/$crate/src/lib.rs"; \
    done \
    && echo 'fn main() {}' > crates/dataz-sqlite-worker/src/main.rs
RUN mkdir -p crates/dataz-core/src && echo '' > crates/dataz-core/src/lib.rs \
    && mkdir -p crates/dataz-web/src && echo 'fn main() {}' > crates/dataz-web/src/main.rs \
    && mkdir -p crates/dataz-mcp/src && echo '' > crates/dataz-mcp/src/lib.rs && echo 'fn main() {}' > crates/dataz-mcp/src/main.rs \
    && mkdir -p crates/dataz-cli/src && echo 'fn main() {}' > crates/dataz-cli/src/main.rs \
    && mkdir -p src-tauri/src && echo 'fn main() {}' > src-tauri/src/main.rs && echo 'pub fn run() {}' > src-tauri/src/lib.rs

COPY src-tauri/build.rs src-tauri/
COPY src-tauri/tauri.conf.json src-tauri/

RUN case "$TARGETARCH" in \
      amd64) rust_target=x86_64-unknown-linux-gnu; lib_arch=x86_64-linux-gnu ;; \
      arm64) rust_target=aarch64-unknown-linux-gnu; lib_arch=aarch64-linux-gnu ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    LIBRARY_PATH="/usr/lib/$lib_arch" \
    PKG_CONFIG_PATH="/usr/lib/$lib_arch/pkgconfig" \
    PKG_CONFIG_SYSROOT_DIR="/" \
    RUSTFLAGS="-L native=/usr/lib/$lib_arch" \
    cargo zigbuild --locked --release -p dataz-web --target "$rust_target"

FROM backend_dependencies AS backend
# Copy real sources and rebuild (only application code recompiles)
COPY crates/ crates/
# dataz-sql-dialect/build.rs embeds plugins/dialects; dataz-types/build.rs embeds
# plugins/connection-types (database manifest + DatabaseType enum);
# either directory missing makes the build script panic.
COPY plugins/dialects/ plugins/dialects/
COPY plugins/connection-types/ plugins/connection-types/
COPY --from=release_metadata /Cargo.lock ./Cargo.lock
COPY --from=release_metadata /crates/dataz-web/Cargo.toml crates/dataz-web/Cargo.toml
COPY --from=release_metadata /src-tauri/Cargo.toml src-tauri/Cargo.toml
COPY --from=release_metadata /src-tauri/tauri.conf.json src-tauri/tauri.conf.json

# Docker COPY preserves original file timestamps, which may be older than the
# dummy-source binary compiled above. Touch all .rs files so cargo detects the
# source change and recompiles instead of reusing the dummy binary.
RUN find crates/ -name '*.rs' -exec touch {} +

RUN case "$TARGETARCH" in \
      amd64) rust_target=x86_64-unknown-linux-gnu; lib_arch=x86_64-linux-gnu ;; \
      arm64) rust_target=aarch64-unknown-linux-gnu; lib_arch=aarch64-linux-gnu ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    LIBRARY_PATH="/usr/lib/$lib_arch" \
    PKG_CONFIG_PATH="/usr/lib/$lib_arch/pkgconfig" \
    PKG_CONFIG_SYSROOT_DIR="/" \
    RUSTFLAGS="-L native=/usr/lib/$lib_arch" \
    cargo zigbuild --locked --release -p dataz-web --target "$rust_target" && \
    mkdir -p "/out/linux/$TARGETARCH" && \
    cp "/app/target/$rust_target/release/dataz-web" "/out/linux/$TARGETARCH/"

# Stage 3: Final image
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
ARG TARGETPLATFORM
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fontconfig \
    fonts-dejavu-core \
    libfreetype6 \
    libssl3 \
    openjdk-17-jre-headless \
    && rm -rf /var/lib/apt/lists/*
COPY --from=backend /out/${TARGETPLATFORM}/dataz-web /usr/local/bin/
COPY --from=frontend /app/dist /app/static
ENV DATAZ_STATIC_DIR=/app/static
ENV DATAZ_DATA_DIR=/app/data
ENV DATAZ_BACKUP_ROOT=/app/backups
ENV DBX_JAVA_BIN=/usr/bin/java
EXPOSE 4224
CMD ["dataz-web"]
