// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node webhook.mjs <a compiled example that exports POST, or one that listens> [the address it listens at]
// Calls the webhook of an example as our API does: a right call has to be taken, a changed one has to be refused.
import { createHmac, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const key = randomBytes(24);
process.env.NOVITORA_WEBHOOK_SECRET = `whsec_${key.toString("base64")}`;
const [example, address] = process.argv.slice(2);
const { POST } = await import(pathToFileURL(example).href);
const body = '{"id":"evt_1","type":"job.succeeded","data":{"id":"job_1","download_url":"https://example.com/x"}}';
const time = String(Math.floor(Date.now() / 1000));
const signature = `v1,${createHmac("sha256", key).update(`evt_1.${time}.${body}`).digest("base64")}`;
const headers = { "webhook-id": "evt_1", "webhook-timestamp": time, "webhook-signature": signature };
const ask = async (text) => {
  const call = { method: "POST", headers: { "content-type": "application/json", ...headers }, body: text };
  if (!address) return (await POST(new Request("http://127.0.0.1/hook", call))).status;
  for (let left = 50; ; left--) {
    try {
      return (await fetch(address, call)).status;
    } catch (error) {
      if (!left) throw error; // it may listen only a moment after it was loaded
      await new Promise((next) => setTimeout(next, 100));
    }
  }
};
const got = [await ask(body), await ask(`${body} `)];
if (got.join() !== "200,400") throw new Error(`the example answers ${got}, and should answer 200,400`);
const kept = globalThis.keptInRedis && [...globalThis.keptInRedis.values()].join();
if ((kept ?? "done") !== "done") throw new Error(`the example leaves "${kept}" in Redis, and should leave "done"`);
process.exit(0); // an example that listens would go on
