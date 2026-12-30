// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// A program of a customer beside the container: a job, its file, its webhook, and a mistake on demand.
//
// Usage: node examples/container.mjs <address of the test server> <the name it can call this program by>
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const [base, name] = process.argv.slice(2);
const events = [];
const shop = http.createServer(async (request, response) => {
  events.push(JSON.parse((await request.toArray()).join("")));
  response.end();
});
await once(shop.listen(0), "listening");

const run = async () => {
  const answer = await fetch(`${base}/v1/tools/convert?wait=20`, {
    method: "POST",
    headers: { authorization: "Bearer nvt_live_eu_demo", "content-type": "application/json" },
    body: JSON.stringify({
      file: "https://files.example/drawing.svg",
      to: "png",
      reference: "order-1042",
      webhook_url: `http://${name}:${shop.address().port}/novitora`,
    }),
  });
  return answer.json();
};

await fetch(`${base}/_reset`, { method: "POST" });
const job = await run();
assert.equal(job.status, "succeeded");
assert.equal(new URL(job.download_url).origin, base);
const file = Buffer.from(await (await fetch(job.download_url)).arrayBuffer());
assert.equal(file.subarray(1, 4).toString(), "PNG");

const mistake = { do: "fail_job", tool: "convert", code: "password_required" };
await fetch(`${base}/_faults`, { method: "POST", body: JSON.stringify(mistake) });
assert.equal((await run()).error.code, "password_required");
const jobs = await (await fetch(`${base}/_jobs`)).json();
assert.deepEqual(
  jobs.map(({ paid }) => paid),
  [true, false],
);
for (let waited = 0; events.length < 2 && waited < 5000; waited += 50) await sleep(50);
assert.deepEqual(
  events.map(({ type, data }) => [type, data.reference]),
  [
    ["job.succeeded", "order-1042"],
    ["job.failed", "order-1042"],
  ],
);

// Docker looks every two seconds whether it is up. That is no call of the test, and takes no mistake from it.
await fetch(`${base}/_reset`, { method: "POST" });
await fetch(`${base}/_faults`, { method: "POST", body: JSON.stringify({ do: "limit" }) });
await sleep(3000);
assert.equal((await run()).error.code, "rate_limited");
assert.equal((await (await fetch(`${base}/_calls`)).json()).length, 1);
console.log(`the container at ${base}, called by ${name}: all as it should be`);
process.exit(0);
