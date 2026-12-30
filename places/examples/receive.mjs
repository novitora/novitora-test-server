// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node receive.mjs <folder of the installed library> <port> <path>, with NOVITORA_WEBHOOK_SECRET
// The program of a customer that the pages of the command line speak of: it takes webhooks, and refuses what isn't signed.
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [library, port, path] = process.argv.slice(2);
const { verifyWebhook } = await import(
  pathToFileURL(join(library, "node_modules/@novitora/sdk/dist/esm/node.js")).href
);
createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (request.url !== path) return response.writeHead(404).end();
  await verifyWebhook(Buffer.concat(chunks).toString(), request.headers, {
    secret: process.env.NOVITORA_WEBHOOK_SECRET,
  }).then(
    () => response.writeHead(200).end("ok"),
    () => response.writeHead(400).end("no"),
  );
}).listen(Number(port), "127.0.0.1", () => console.error("receives"));
