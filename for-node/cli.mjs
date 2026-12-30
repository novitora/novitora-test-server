#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The test server as a program of its own, for every language that isn't JavaScript.
//
// Usage: novitora-test-server [--port 8787] [--speed 20] [--container] [--json]
//
// --port       where it listens, 0 for any free one
// --speed      how many times faster than at the API time runs
// --container  listens to the network of a container, and calls the computer around it when a webhook goes to localhost
// --json       says in one line of JSON where it is, for a program that starts it, and ends when that program ends
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEMO_SECRET } from "./server/accounts.mjs";
import { listen } from "./server/main.mjs";
import { FOR_PROGRAMS } from "./server/ways.mjs";

const KEY = "nvt_live_eu_demo";
const AROUND = "host.docker.internal";

const stop = (text) => {
  console.error(text);
  process.exit(2);
};

/** The computer around this container: by its name, or on Linux, where Docker gives it none, by the way out. */
const aroundUs = async () => {
  try {
    await lookup(AROUND);
    return AROUND;
  } catch {
    const way = readFileSync("/proc/net/route", "utf8")
      .split("\n")
      .map((line) => line.split("\t"))
      .find(([, to, by]) => to === "00000000" && by);
    return way ? [6, 4, 2, 0].map((at) => Number.parseInt(way[2].slice(at, at + 2), 16)).join(".") : null;
  }
};

let options;
try {
  ({ values: options } = parseArgs({
    options: {
      port: { type: "string", default: "8787" },
      speed: { type: "string", default: String(FOR_PROGRAMS.speed) },
      container: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  }));
} catch (error) {
  stop(error.message);
}
if (options.help) {
  console.log("Usage: novitora-test-server [--port 8787] [--speed 20] [--container] [--json]");
  process.exit(0);
}
if (!/^\d{1,5}$/.test(options.port) || Number(options.port) > 65_535) stop("--port is a number from 0 to 65535.");
if (!(Number(options.speed) > 0 && Number(options.speed) <= 10_000)) stop("--speed is a number above 0, up to 10000.");

const { port } = await listen({
  ...FOR_PROGRAMS,
  port: Number(options.port),
  speed: Number(options.speed),
  ...(options.container && { host: "0.0.0.0", isInContainer: true, localhost: await aroundUs() }),
}).catch((error) => stop(`The test server did not start: ${error.message}`));

const url = `http://127.0.0.1:${port}`;
if (options.json) {
  console.log(JSON.stringify({ url, key: KEY, webhook_secret: DEMO_SECRET }));
  process.stdin.on("end", () => process.exit(0)).resume();
} else {
  console.log(`Novitora test server on ${options.container ? `port ${port}` : url}
key             ${KEY}
webhook secret  ${DEMO_SECRET}
It converts nothing: every result is a small example. Mistakes on demand: POST ${url}/_faults`);
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
