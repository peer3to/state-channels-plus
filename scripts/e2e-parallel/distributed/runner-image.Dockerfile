# node:22.23.5-bookworm-slim. udx-native 1.22.3 (via hyperswarm) segfaults on load on Node 20 and
# 22.12-22.13; yarn.lock pins 1.21.3, but an install without it (a consumer's, the packed-tools test)
# resolves 1.22.3.
ARG NODE_IMAGE=node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
ARG FOUNDRY_IMAGE=ghcr.io/foundry-rs/foundry@sha256:8347b728d5d393dac1c018691b36f506d23b9dcd78341d40ea0fcb11c3a19cdd
# the parachain dev node for --parachain runs, published by peer3-parachain
# (peer3-parachain e1cc583), pulled from the private GHCR package. Worker
# protocol 17 needs a node with `--light-client`
ARG PEER3_NODE_IMAGE=ghcr.io/peer3to/zero-fee-node@sha256:004f621f003a81fc83a45ea4b37ccff019b7d8454530629360b14bc631eebb95
FROM ${FOUNDRY_IMAGE} AS foundry
FROM ${PEER3_NODE_IMAGE} AS peer3node

FROM ${NODE_IMAGE}

# The browser gates launch the Chromium that Playwright ships with this exact
# version, so it has to match the version yarn.lock resolves for `playwright`.
# e2eParallelBrowserTasks.test.ts fails when the two drift apart.
ARG PLAYWRIGHT_VERSION=1.60.0

# Chromium lives in the image rather than being downloaded per environment: the
# container filesystem is read-only apart from its own volume.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# The container keeps the default 64MB /dev/shm, too small for Chromium's shared
# memory, so the gates move it to /tmp here.
ENV SCP_BROWSER_CONTAINED=1

RUN apt-get update \
    && apt-get install --yes --no-install-recommends \
        build-essential \
        ca-certificates \
        git \
        python3 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@10.15.0 tar@7.5.22 \
    && groupadd --gid 10001 runner \
    && useradd --uid 10001 --gid 10001 --create-home runner

RUN npx --yes playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX ${PLAYWRIGHT_BROWSERS_PATH}

COPY --from=foundry /usr/local/bin/forge /usr/local/bin/forge
COPY --from=foundry /usr/local/bin/cast /usr/local/bin/cast
COPY --from=foundry /usr/local/bin/anvil /usr/local/bin/anvil
COPY --from=foundry /usr/local/bin/chisel /usr/local/bin/chisel
COPY --from=peer3node /usr/local/bin/zero-fee-node /usr/local/bin/zero-fee-node

USER runner
WORKDIR /environment
