#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/** Everything about one scenario with one client, to find out why it is red:
 *    node suite/start.mjs --script show.mjs --client cli --only two-files-with-one-name */
import { parseArgs } from "node:util";
import { nothingElse } from "./guard.mjs";
import { runOne } from "./one.mjs";
import { scenarios } from "./scenarios.mjs";

const { values: asked } = parseArgs({
  options: {
    client: { type: "string" },
    only: { type: "string" },
    packages: { type: "string" },
    server: { type: "string" },
    with: { type: "string" },
  },
});
await nothingElse();
for (const scenario of scenarios().filter(({ id }) => id.includes(asked.only))) {
  const { runs, journal, wrong, files, ms } = await runOne(scenario, {
    client: asked.client,
    packages: asked.packages,
    server: asked.server,
    runtime: asked.with,
  });
  console.log(`${scenario.id}: ${wrong.length ? "red" : "green"} in ${ms} ms`);
  for (const text of wrong) console.log(`  wrong: ${text}`);
  for (const { answer, said } of runs)
    console.log(`  said: ${said.trim().slice(0, 4000)}\n  answer: ${JSON.stringify(answer)?.slice(0, 3000)}`);
  for (const { n, at_ms, method, path, status, ended, fault, headers } of journal.calls)
    console.log(
      `  ${n}. ${at_ms} ms ${method} ${path.slice(0, 100)} ${status} ${ended}${fault ? ` (${fault})` : ""} ${headers["idempotency-key"] ?? ""} ${headers.range ?? ""}`,
    );
  for (const job of journal.jobs) console.log(`  job ${JSON.stringify(job).slice(0, 600)}`);
  console.log(`  files: ${JSON.stringify(Object.entries(files).map(([path, { size }]) => `${path} ${size}`))}`);
}
