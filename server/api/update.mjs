#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Asks the live API what it says about itself, without a key, and keeps the answers beside this file. The server and the
// scenarios work with these copies and never ask again.
//
// Usage: node server/api/update.mjs
//
// Writes: openapi.json     every call
//         formats.json     what converts into what
//         tools.json       the list of tools
//         tools/<name>.json  one tool with all its options
//         options.json     which options of `convert` belong to a format that comes in, and to one that goes out
// What none of these answers says stands in own.json, written by hand.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const API = "https://api.novitora.com/v1";
const HERE = import.meta.dirname;
const PAUSE_MS = 150; // anybody may ask, so ask gently

const ask = async (path) => {
  const response = await fetch(`${API}/${path}`, { signal: AbortSignal.timeout(30_000) });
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

const COMES_IN = formats.data.map(({ name }) => name);
const GOES_OUT = [...new Set(formats.data.flatMap(({ converts_to }) => converts_to))].sort();
const about = new Set(["file", "files", "to", "from_format", "file_name"]);
const optionsOf = async (query) =>
  Object.keys((await ask(`tools/convert?${query}`)).input_schema.properties).filter((name) => !about.has(name));
const options = { from: {}, to: {} };
for (const name of COMES_IN) options.from[name] = await optionsOf(`from_format=${encodeURIComponent(name)}`);
for (const name of GOES_OUT) options.to[name] = await optionsOf(`to=${encodeURIComponent(name)}`);

// Only now, when every answer is here, is anything replaced.
mkdirSync(join(HERE, "tools"), { recursive: true });
for (const old of readdirSync(join(HERE, "tools"))) rmSync(join(HERE, "tools", old));
keep("openapi.json", openapi);
keep("formats.json", formats);
keep("tools.json", list);
for (const tool of tools) keep(join("tools", `${tool.name}.json`), tool);
keep("options.json", options);
console.log(`${names.length} tools, ${COMES_IN.length} formats, ${Object.keys(openapi.paths).length} addresses`);
