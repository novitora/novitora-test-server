// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The driver of the command line. Reads one scenario as one line of JSON, runs the command a person would type, and writes
// one line of JSON back:
//
//   NOVITORA_PACKAGES=<folder with node_modules> node drivers/cli.mjs
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const given = JSON.parse(readFileSync(0, "utf8"));
// What a scenario puts behind the address begins with / or ?, so the address itself is over by then.
if (
  !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(given.base_url) ||
  !/^([/?][\w/?=]*)?$/.test(given.client?.base_url_ends ?? "")
) {
  console.error(
    `This driver takes a whole address of this machine, and not ${JSON.stringify(given.base_url + (given.client?.base_url_ends ?? ""))}.`,
  );
  process.exit(2);
}
const { run = {}, client = {} } = given;
const flag = (name, value) => (value === undefined ? [] : [name, String(value)]);
/** The command for a scenario that is written for every client. */
const usual = () => [
  "run",
  run.tool,
  ...(run.files ?? [run.file]).filter(Boolean),
  ...flag("--to", run.to),
  ...flag("--out", run.save_to),
  ...flag("--max-wait", run.max_wait_s),
  ...(run.files ? ["--together"] : []),
  ...Object.entries(run.options ?? {}).flatMap(([name, value]) => ["--option", `${name}=${value}`]),
  ...Object.entries(run.more_files ?? {}).flatMap(([name, path]) => ["--file", `${name}=${path}`]),
  "--json",
];
const HOME = resolve(process.env.NOVITORA_PACKAGES ?? ".");
const command = join(HOME, "node_modules", "novitora", "dist", "cli.js");
const began = performance.now();
const child = spawn(process.execPath, [command, ...(run.args ?? usual())], {
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    ...run.env,
    NOVITORA_API_KEY: client.api_key ?? given.api_key,
    NOVITORA_BASE_URL: given.base_url + (client.base_url_ends ?? ""),
  },
});
child.stdin.on("error", () => {});
child.stdin.end(run.stdin ?? "");
// Ctrl-C reaches both of us, as in a terminal; the command says what comes of it.
process.on("SIGINT", () => {});
let out = "";
child.stdout.on("data", (text) => {
  out += text;
});
child.stderr.on("data", (text) => process.stderr.write(text));
child.on("close", (exit, signal) => {
  let list = null;
  try {
    list = JSON.parse(out);
  } catch {
    // Without --json these are paths, one on each line.
  }
  const jobs = Array.isArray(list) ? list : [];
  const wrong = jobs.find((one) => one.error);
  const paths = Array.isArray(list) ? jobs.flatMap((one) => one.outputs ?? []) : out.split("\n").filter(Boolean);
  const result = {
    ends: exit === 0 ? "ok" : "error",
    exit,
    signal,
    code: wrong?.error.code ?? undefined,
    message: wrong?.error.message,
    request_id: wrong?.error.request_id ?? undefined,
    job: jobs.find((one) => one.job_id)?.job_id,
    job_status: jobs[0]?.status,
    entries: Array.isArray(list) ? list.length : undefined,
    saved: paths.map((path) => relative(process.cwd(), path).replaceAll(sep, "/")),
    said: out.slice(0, 20_000),
    ms: Math.round(performance.now() - began),
  };
  console.log(JSON.stringify(result));
  process.exit(0);
});
