# syntax=docker/dockerfile:1.7

FROM node:24-bookworm AS build

WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM micuks/waylay@sha256:fe4a53ff543a38ee877c0ea2791f9ce237a667ebf579387347cf8f28b62597b5

ARG S6_OVERLAY_VERSION=3.2.0.0
ARG TARGETARCH

USER root

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends xz-utils ca-certificates curl; \
    build_arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "${build_arch}" in \
      amd64) s6arch="x86_64" ;; \
      arm64) s6arch="aarch64" ;; \
      *) echo "unsupported architecture: ${build_arch}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/s6-overlay-noarch.tar.xz \
      "https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/s6-overlay-noarch.tar.xz"; \
    curl -fsSL -o /tmp/s6-overlay-arch.tar.xz \
      "https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/s6-overlay-${s6arch}.tar.xz"; \
    tar -C / -Jxpf /tmp/s6-overlay-noarch.tar.xz; \
    tar -C / -Jxpf /tmp/s6-overlay-arch.tar.xz; \
    rm -f /tmp/s6-overlay-noarch.tar.xz /tmp/s6-overlay-arch.tar.xz; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app/qbridge

COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/dist ./dist
COPY package.json ./
COPY docker/healthcheck.sh ./healthcheck
COPY docker/s6/cont-init.d/ /etc/cont-init.d/
COPY docker/s6/s6-rc.d/ /etc/s6-overlay/s6-rc.d/

RUN set -eux; \
    chmod +x /app/qbridge/healthcheck; \
    chmod +x /etc/cont-init.d/00-qbridge-setup; \
    chmod +x /etc/s6-overlay/s6-rc.d/waylay/run /etc/s6-overlay/s6-rc.d/qbridge/run; \
    mkdir -p /home/node/.config /data/database /data/media /data/state/waylay /data/state/login /data/logs; \
    rm -rf /home/node/.config/QQ; \
    ln -s /data/state/waylay /home/node/.config/QQ; \
    chown -R node:node /app/qbridge /home/node/.config /data

ENV NODE_ENV=production \
    S6_BEHAVIOUR_IF_STAGE2_FAILS=2

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
  CMD ["/app/qbridge/healthcheck"]

ENTRYPOINT ["/init"]
CMD []
