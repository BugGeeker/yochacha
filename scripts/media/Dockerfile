FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl xz-utils pkg-config cmake nasm ninja-build meson zlib1g-dev
ARG TARGETARCH
COPY build.sh sources.lock /build/
RUN --network=none --mount=type=bind,from=archives,target=/sources \
    YO_MEDIA_SOURCES=/sources bash /build/build.sh linux-$TARGETARCH /out
FROM scratch
COPY --from=build /out /
