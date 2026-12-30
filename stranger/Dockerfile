# A machine that knows nothing of us: Node.js with npm, Python with pip, and nothing else.
#   docker build -t stranger stranger
#   docker run --rm --init --cap-drop ALL -e NOVITORA_API_KEY stranger node 1.7.0 --from npm
FROM node:26-slim AS node

FROM python:3.14-slim
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libatomic1 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY try.mjs test-server.mjs javascript.mjs proxy.mjs compare.py invoice.docx /stranger/
COPY kinds /stranger/kinds/
RUN useradd --create-home stranger
USER stranger
WORKDIR /home/stranger
ENTRYPOINT ["node", "/stranger/try.mjs"]
