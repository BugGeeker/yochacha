FROM --platform=$BUILDPLATFORM node:22.22.3-bookworm-slim AS web
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/web apps/web
COPY packages packages
COPY apps/api/package.json apps/api/
COPY tests/e2e/package.json tests/e2e/
RUN corepack enable && pnpm install --frozen-lockfile && pnpm --filter @yochacha/web build

FROM rust:1.96-bookworm AS api
ARG TARGETARCH
# rav1e selects SIMD routines at runtime. NASM is only a build dependency.
RUN if [ "$TARGETARCH" = amd64 ]; then apt-get update && apt-get install -y --no-install-recommends nasm && rm -rf /var/lib/apt/lists/*; fi
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY apps/api apps/api
COPY apps/web/src/messages.json apps/web/src/messages.json
# 外部缓存可能已有时间戳更晚的产物，源码更新后重新编译工作区。
RUN --mount=type=cache,target=/usr/local/cargo/registry --mount=type=cache,id=yochacha-target-$TARGETARCH,target=/src/target \
    find apps/api/src apps/api/migrations crates -type f \( -name "*.rs" -o -name "*.sql" \) -exec touch {} + && \
    cargo build --release --locked -j 3 --bins --features yo-media/avif-asm && cp target/release/yochacha target/release/yo-origin /bin/

FROM scratch AS binaries
COPY --from=api /bin/yochacha /bin/yo-origin /

FROM debian:trixie-slim AS gallery
COPY LICENSE /usr/share/doc/yochacha/LICENSE
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg poppler-utils poppler-data curl && \
    rm -rf /var/lib/apt/lists/* && mkdir /data /ipc && chown 10001:10001 /data /ipc && \
    for codec in libsvtav1 libx264 aac png; do ffmpeg -hide_banner -encoders | grep -w "$codec" >/dev/null || exit 1; done
COPY --from=web /src/apps/web/dist /web
COPY --from=web /src/packages/ui/src/shadcn-vue/LICENSE /web/licenses/shadcn-vue.txt
COPY --from=api /bin/yochacha /bin/yo-origin /usr/local/bin/
USER 10001:10001
ENV YOCHACHA_BIND=0.0.0.0:4380 YOCHACHA_DATA=/data YOCHACHA_WEB=/web
EXPOSE 4380
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s CMD curl -fsS http://127.0.0.1:4380/api/health || exit 1
ENTRYPOINT ["/usr/local/bin/yochacha"]
