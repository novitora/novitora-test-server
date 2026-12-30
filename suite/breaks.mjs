#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/**
 * Shows that the scenarios notice something. Each entry of breaks.json breaks one rule in a copy of a published package,
 * and every scenario it names has to be red with that copy.
 *
 *   node suite/start.mjs --script breaks.mjs                       all of them, about two minutes
 *   --only no-repeat-key,no-size-check                             these breaks
 *   --packages <folder>                                            other packages than those in packages-for-breaks/
 *   --at-once <number>                                             how many scenarios run at the same time
 *
 * A break changes one line of a package, so it fits the version that breaks.json names, and `node suite/prepare.mjs
 * --for-breaks` fetches just these. They stay as they are when a new version comes out: a break proves a scenario, and says
 * nothing about a package. A scenario for something new may need a newer version: raise it there, and mend what no longer fits.
 *
 * Ends with 0 when everything that has to be red is red, and prints why it is. Read the reasons of a new break: a scenario
 * counts only when it is red for what the break did.
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { nothingElse } from "./guard.mjs";
import { CLIENTS, inside, runOne } from "./one.mjs";
import { scenarios } from "./scenarios.mjs";

const ROOT = join(import.meta.dirname, "..");
const { values: asked } = parseArgs({
  options: {
    only: { type: "string" },
    packages: { type: "string", default: join(ROOT, "packages-for-breaks") },
    server: { type: "string" },
    "at-once": { type: "string" },
  },
});
await nothingElse();

/** A copy of a package in which something is broken. */
const broken = ({ client, edits }) => {
  const folder = mkdtempSync(join(tmpdir(), "broken-"));
  const own = CLIENTS[client].packages ?? client;
  const [from, to] = [join(asked.packages, own), join(folder, own)];
  cpSync(from, to, { recursive: true });
  for (const { file, changes } of edits) {
    const path = inside(to, file);
    let text = readFileSync(path, "utf8");
    for (const { find, put } of changes) {
      const times = text.split(find).length - 1;
      if (times !== 1) throw new Error(`${file} has this text ${times} times, and should have it once: ${find}`);
      text = text.replace(find, () => put);
    }
    writeFileSync(path, text);
  }
  return folder;
};

const words = asked.only?.split(",");
const { breaks, versions } = JSON.parse(readFileSync(join(ROOT, "breaks.json"), "utf8"));
const chosen = breaks.filter(({ id }) => !words || words.includes(id));
const atOnce = Number(asked["at-once"] ?? Math.min(24, availableParallelism()));
if (!chosen.length || !(Number.isInteger(atOnce) && atOnce >= 1)) {
  console.error("There is no such break, or --at-once is no number of 1 or more.");
  process.exit(2);
}
const byId = new Map(scenarios().map((one) => [one.id, one]));
let wrong = 0;
for (const [name, version] of Object.entries(versions)) {
  const file = join(asked.packages, name, "version.txt");
  const there = existsSync(file) ? readFileSync(file, "utf8").trim() : "nothing";
  if (there !== version) console.log(`The breaks of ${name} are written for ${version}, and here is ${there}.`);
}
const work = [];
for (const one of chosen) {
  try {
    const packages = broken(one);
    for (const id of one.red) work.push({ one, id, packages });
  } catch (error) {
    wrong++;
    console.log(`DOES NOT FIT  ${one.id}: ${error.message}`);
  }
}
const began = performance.now();
const queue = work.toSorted(
  (a, b) => (byId.get(b.id)?.expect.within_ms ?? 0) - (byId.get(a.id)?.expect.within_ms ?? 0),
);
await Promise.all(
  Array.from({ length: atOnce }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { one, id, packages } = next;
      const scenario = byId.get(id);
      const result = scenario
        ? await runOne(scenario, { client: one.client, packages, server: asked.server })
        : { green: true, wrong: ["there is no such scenario"] };
      if (result.green) {
        wrong++;
        for (const { method, path, status, ended } of result.journal?.calls ?? [])
          result.wrong.push(`${method} ${path} ${status} ${ended}`);
      }
      console.log(
        `${result.green ? "NOT NOTICED" : "red"}  ${one.id}  ${id}\n${result.wrong.map((text) => `         ${text.slice(0, 240)}`).join("\n")}`,
      );
    }
  }),
);
for (const folder of new Set(work.map(({ packages }) => packages))) rmSync(folder, { recursive: true, force: true });
console.log(
  `\n${chosen.length} breaks, ${work.length} runs in ${Math.round((performance.now() - began) / 1000)} s: ${wrong ? `${wrong} NOT NOTICED` : "every one is noticed"}`,
);
process.exit(wrong ? 1 : 0);
