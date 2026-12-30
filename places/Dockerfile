# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
# One place, exactly as its makers ship it, and beside it a Node.js that only the suite uses. That one lies outside of the
# PATH with its own three libraries, so nothing of the place changes. It needs no network.
ARG PLACE
ARG SUITE_NODE
FROM ${SUITE_NODE} AS node
RUN mkdir /suite-node && cp /usr/local/bin/node /suite-node/ && for one in libstdc++.so.6 libgcc_s.so.1 libatomic.so.1; do \
  file=$(find /usr/lib /lib -name "$one" | head -n 1); if [ -n "$file" ]; then cp -L "$file" /suite-node/; fi; done
FROM ${PLACE}
COPY --from=node /suite-node /suite-node
