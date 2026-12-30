#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/**
 * Counts: every option of the command line, and every input of the Action, stands in at least one scenario. The options
 * come from what the packages themselves say, so a new one is missed here until somebody writes a scenario for it.
 *
 *   node suite/start.mjs --script options.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { nothingElse } from "./guard.mjs";
import { scenarios } from "./scenarios.mjs";

const ROOT = join(import.meta.dirname, "..");
const { values: asked } = parseArgs({
  options: { packages: { type: "string", default: join(ROOT, "packages") } },
});
await nothingElse();
const missed = [];
let counted = 0;
const runs = (key) =>
  scenarios().flatMap(({ run = {}, then = [] }) => [run, ...then.map((one) => one.run ?? {})].map((one) => one[key]));

const cli = join(asked.packages, "cli", "node_modules", "novitora", "dist", "cli.js");
if (existsSync(cli)) {
  const helpOf = (words) => execFileSync(process.execPath, [cli, ...words, "--help"], { encoding: "utf8" });
  const partOf = (help, title) => new RegExp(`^${title}:\\n((?: .*\\n|\\n(?= ))*)`, "m").exec(help)?.[1] ?? "";
  /** Every command with its options, as [["-t", "--to"], …]. */
  const commands = (words) => {
    const help = helpOf(words);
    const below = [...partOf(help, "Commands").matchAll(/^ {2}([a-z]+)/gm)].map(([, name]) => name);
    const inside = below.filter((name) => name !== "help").flatMap((name) => commands([...words, name]));
    if (inside.length) return inside;
    const options = [...partOf(help, "Options").matchAll(/^ {2}(?:(-\w), )?(--[a-z-]+)/gm)].map(([, short, long]) =>
      [short, long].filter(Boolean),
    );
    return [{ words, options: options.filter(([, long]) => long !== "--help") }];
  };
  const typed = runs("args").filter(Boolean);
  // `convert` is short for `run convert`, so what one of them was tried with counts for both.
  const same = (words) => words.join(" ").replace(/^convert\b/, "run");
  for (const { words, options } of commands([])) {
    const mine = typed.filter((args) => same(args.slice(0, words.length)) === same(words));
    counted += 1 + options.length;
    if (!mine.length) missed.push(`novitora ${words.join(" ")}`);
    for (const names of options)
      if (!mine.some((args) => args.some((one) => names.includes(one.split("=")[0]))))
        missed.push(`novitora ${words.join(" ")} ${names.at(-1)}`);
  }
}

const about = join(asked.packages, "action", "action.yml");
if (existsSync(about)) {
  const text = readFileSync(about, "utf8")
    .split(/^outputs:/m)[0]
    .split(/^inputs:/m)[1];
  const given = new Set(runs("inputs").flatMap((one) => Object.keys(one ?? {})));
  // The driver gives these two each time.
  for (const name of ["api-key", "base-url"]) given.add(name);
  for (const [, name] of text.matchAll(/^ {2}([a-z-]+):/gm)) {
    counted++;
    if (!given.has(name)) missed.push(`the input ${name} of the Action`);
  }
}
for (const one of missed) console.log(`No scenario has ${one}`);
console.log(`${counted} commands, options and inputs, ${missed.length} without a scenario`);
process.exit(missed.length || !counted ? 1 : 0);
