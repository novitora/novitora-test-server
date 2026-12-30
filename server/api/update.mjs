#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Asks the live API what it says about itself, without a key, and keeps the answers beside this file. The server and the
// scenarios work with these copies and never ask again.
//
// Usage: node server/api/update.mjs   (about a quarter of an hour: it asks once for every pair of formats, and gently)
//
// Writes: openapi.json     every call
//         formats.json     what converts into what
//         tools.json       the list of tools
//         tools/<name>.json  one tool with all its options
//         pairs.json       what `convert` says about each pair of formats: options, errors, notes, price, limits
// What none of these answers says stands in own.json, written by hand.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

const API = "https://api.novitora.com/v1";
const HERE = import.meta.dirname;
const PAUSE_MS = 250; // one internet address may ask 600 times a minute, and you may not be alone on yours
const TRIES = 5;

const ask = async (path, tries = 1) => {
  const response = await fetch(`${API}/${path}`, { signal: AbortSignal.timeout(30_000) });
  if (response.status === 429 && tries < TRIES) {
    await sleep((Number(response.headers.get("retry-after")) || 60) * 1000);
    return ask(path, tries + 1);
  }
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  await sleep(PAUSE_MS);
  return response.json();
};
const keep = (name, value) => writeFileSync(join(HERE, name), `${JSON.stringify(value, null, 1)}\n`);

const openapi = await ask("openapi.json");
const formats = await ask("formats");
const list = await ask("tools");
if (formats.next_cursor || list.next_cursor) throw new Error("A list has a second page now: read that too.");

const names = list.data.map(({ name }) => name);
for (const name of names)
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`This is no name of a tool: ${JSON.stringify(name)}`);
const tools = [];
for (const name of names) tools.push(await ask(`tools/${name}`));

// Each different list is kept once, and a pair names its lists by their place.
const lists = { options: [], error_codes: [], notes: [] };
const placeIn = (name, list) => {
  const at = lists[name].findIndex((one) => isDeepStrictEqual(one, list));
  return at < 0 ? lists[name].push(list) - 1 : at;
};
const NO_OPTIONS = new Set(["file", "files", "to", "from_format", "file_name"]);
const usual = tools.find(({ name }) => name === "convert");
const factsOf = async (from, to) => {
  const one = await ask(`tools/convert?${new URLSearchParams({ from_format: from, to })}`);
  const options = Object.keys(one.input_schema.properties).filter((name) => !NO_OPTIONS.has(name));
  if ("password" in one.settings_schema.properties) options.push("password");
  if (!isDeepStrictEqual(usual.notes, one.notes.slice(0, usual.notes.length)))
    throw new Error(`The notes for ${from} to ${to} no longer begin with those of convert.`);
  return [
    placeIn("options", options),
    placeIn("error_codes", one.error_codes),
    placeIn("notes", one.notes.slice(usual.notes.length)),
    one.price.credits,
    one.max_run_seconds,
    one.max_file_size,
  ];
};
const pairs = {};
for (const { name, converts_to } of formats.data) {
  pairs[name] = {};
  for (const to of converts_to) pairs[name][to] = await factsOf(name, to);
}
// A document asked for in the format it has comes back as it was: the same answer for each of them.
const unchanged = await factsOf("pdf", "pdf");

// Only now, when every answer is here, is anything replaced.
mkdirSync(join(HERE, "tools"), { recursive: true });
for (const old of readdirSync(join(HERE, "tools"))) rmSync(join(HERE, "tools", old));
keep("openapi.json", openapi);
keep("formats.json", formats);
keep("tools.json", list);
for (const tool of tools) keep(join("tools", `${tool.name}.json`), tool);
const lines = (value) => Object.entries(value).map(([key, one]) => `  ${JSON.stringify(key)}: ${JSON.stringify(one)}`);
const inLines = (value) => `{\n${lines(value).join(",\n")}\n }`;
const inRows = (list) => `[\n${list.map((one) => `  ${JSON.stringify(one)}`).join(",\n")}\n ]`;
const parts = Object.entries(lists).map(([name, list]) => ` "${name}": ${inRows(list)}`);
parts.push(` "unchanged": ${JSON.stringify(unchanged)}`, ` "pairs": ${inLines(pairs)}`);
writeFileSync(join(HERE, "pairs.json"), `{\n${parts.join(",\n")}\n}\n`);
console.log(`${names.length} tools, ${formats.data.length} formats, ${Object.keys(openapi.paths).length} addresses`);
