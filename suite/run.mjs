#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/**
 * Takes one client or all of them through the scenarios. Refuses to run where anything but this machine can be reached:
 * on Linux start it with suite/start.mjs, which puts it into a container without a network.
 *
 *   node suite/run.mjs                            all five clients, every scenario they can do
 *   --client node,cli                             these clients: node, python, asyncio, cli, action
 *   --only lost,webhook                           the scenarios with one of these words in their id
 *   --not more-than-4                             leaves out the scenarios with one of these words in their id
 *   --short                                       the short list
 *   --packages <folder>                           what a customer gets, as suite/prepare.mjs lays it out
 *   --server <folder>                             another test server: only it runs from there, never the judge
 *   --with "bun"                                  the program that runs the driver: "deno run -A", "python3.11"
 *   --told                                        with the log on, and a listener that throws at every event
 *   --json                                        one line of JSON for each scenario, and nothing else
 *   --at-once <number>                            how many scenarios run at the same time
 *
 * Ends with 0 when nothing is red but what stands in known-red.json.
 */
import { existsSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { nothingElse } from "./guard.mjs";
import { isOnlySlow } from "./judge.mjs";
import { CLIENTS, runOne } from "./one.mjs";
import { GROUPS, scenarios, whyNot } from "./scenarios.mjs";

const ROOT = join(import.meta.dirname, "..");
const { values: asked } = parseArgs({
  options: {
    client: { type: "string", default: Object.keys(CLIENTS).join() },
    only: { type: "string" },
    not: { type: "string" },
    short: { type: "boolean" },
    packages: { type: "string", default: join(ROOT, "packages") },
    server: { type: "string", default: join(ROOT, "server") },
    with: { type: "string" },
    told: { type: "boolean" },
    json: { type: "boolean" },
    "at-once": { type: "string" },
  },
});
const stop = (text) => {
  console.error(text);
  process.exit(2);
};
await nothingElse().catch((error) => stop(error.message));

const clients = asked.client.split(",");
for (const client of clients)
  if (!CLIENTS[client]) stop(`There is no client "${client}". There are: ${Object.keys(CLIENTS).join(", ")}.`);
const words = asked.only?.split(",");
const without = asked.not?.split(",") ?? [];
// A word that fits nothing leaves nothing out, and the one who wrote it would not see that.
for (const word of without)
  if (!word || !scenarios().some(({ id }) => id.includes(word))) stop(`--not: no scenario has "${word}" in its id.`);
const chosen = scenarios().filter(
  ({ id, short }) =>
    (!words || words.some((word) => id.includes(word))) &&
    !without.some((word) => id.includes(word)) &&
    (!asked.short || short),
);
if (!chosen.length) stop("No scenario has such an id.");
const packages = resolve(asked.packages);
const known = JSON.parse(readFileSync(join(ROOT, "known-red.json"), "utf8"));
const say = (text) => asked.json || console.log(text);

const work = [];
const left = new Map(clients.map((client) => [client, []]));
for (const client of clients)
  for (const scenario of chosen) {
    const why = whyNot(scenario, client);
    if (why) left.get(client).push([scenario.id, why]);
    else work.push({ client, scenario });
  }
if (!work.length) stop("None of these clients can do any of these scenarios.");
const began = performance.now();
const results = [];
const atOnce = Number(asked["at-once"] ?? Math.min(24, availableParallelism()));
if (!(Number.isInteger(atOnce) && atOnce >= 1)) stop("--at-once is a number of 1 or more.");
/** The long ones first, so that none of them runs alone at the end. */
const queue = work.toSorted((a, b) => (b.scenario.expect.within_ms ?? 0) - (a.scenario.expect.within_ms ?? 0));
const tell = (result) => {
  results.push(result);
  const { id, client, green, isKnown, wrong, ms } = result;
  if (asked.json) console.log(JSON.stringify({ id, client, green, known: isKnown, wrong, ms }));
  else if (!green)
    say(`${isKnown ? "known" : "RED  "}  ${client}  ${id}\n${wrong.map((text) => `         ${text}`).join("\n")}`);
};
const runNext = async ({ client, scenario }) => {
  const result = await runOne(scenario, {
    client,
    packages,
    server: resolve(asked.server),
    runtime: asked.with,
    told: asked.told,
  }).catch((error) => ({
    id: scenario.id,
    client,
    green: false,
    wrong: [`the suite itself went wrong: ${error.stack}`],
    ms: 0,
  }));
  return { ...result, isKnown: known[client]?.[scenario.id] !== undefined };
};
const slow = [];
await Promise.all(
  Array.from({ length: atOnce }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const result = await runNext(next);
      if (isOnlySlow(result.wrong) && !result.isKnown) slow.push(next);
      else tell(result);
    }
  }),
);
// What was red for its time alone runs once more, when nothing else does. A program that hangs hangs again.
for (const next of slow) {
  say(`again, because it was only slow: ${next.client} ${next.scenario.id}`);
  tell(await runNext(next));
}

const versionOf = (client) => {
  const file = join(packages, CLIENTS[client].packages ?? client, "version.txt");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "as it is there";
};
say("");
for (const client of clients) {
  const mine = results.filter((one) => one.client === client);
  const red = mine.filter(({ green }) => !green);
  const groups = GROUPS.map((group) => {
    const all = mine.filter(({ id }) => scenarios().find((one) => one.id === id).group === group);
    return all.length ? `${group} ${all.filter(({ green }) => green).length}/${all.length}` : null;
  }).filter(Boolean);
  say(
    `${client.padEnd(8)}${versionOf(client).padEnd(20)}${mine.length - red.length} green, ${red.length} red (${red.filter(({ isKnown }) => isKnown).length} known), ${left.get(client).length} left out   ${groups.join(", ")}`,
  );
  const reasons = Map.groupBy(left.get(client), ([, why]) => why);
  for (const [why, all] of reasons) say(`${" ".repeat(16)}left out: ${all.length} because ${why}`);
  for (const { id, green, isKnown } of mine)
    if (green && isKnown) say(`${" ".repeat(16)}${id} is green now: take it out of known-red.json`);
}
const news = results.filter(({ green, isKnown }) => !green && !isKnown).length;
say(
  `\n${results.length} runs in ${Math.round((performance.now() - began) / 1000)} s: ${news ? `${news} RED` : "nothing new is red"}`,
);
process.exit(news ? 1 : 0);
