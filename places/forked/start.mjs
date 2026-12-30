// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/forked/start.mjs <gunicorn|celery|pool> <folder with our library> <folder with the servers> <python> [options of suite/run.mjs]
// Takes our Python library through the scenarios inside of a program that splits into processes, and then sends 24 jobs
// into three of its processes at once.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [how, packages, tools, python, ...options] = process.argv.slice(2);
const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const driver = [python, file("driver.py"), how, tools];
const { status } = spawnSync(
  process.execPath,
  [file("../../suite/run.mjs"), "--client", "python", "--packages", packages, "--with", driver.join(" "), ...options],
  { stdio: "inherit" },
);
if (status !== 0) process.exit(status ?? 1);

const server = spawn(process.execPath, [file("../../server/main.mjs"), "0", "20"], {
  stdio: ["ignore", "pipe", "inherit"],
});
const address = await new Promise((done) =>
  server.stdout.once("data", (text) => done(/http:\/\/127\.0\.0\.1:\d+/.exec(text)[0])),
);
const { stdout, stderr } = spawnSync(python, [...driver.slice(1), "--many"], {
  input: JSON.stringify({ base_url: address, api_key: "nvt_live_eu_demo" }),
  encoding: "utf8",
  timeout: 60_000,
  env: { ...process.env, LD_LIBRARY_PATH: undefined, PYTHONPATH: packages },
});
const { calls, jobs } = await (await fetch(`${address}/_journal`)).json();
server.kill();
let answer;
try {
  answer = JSON.parse(stdout.trim().split("\n").at(-1));
} catch {
  answer = { ends: "nothing", wrong: [stderr.slice(-3000)] };
}
const starts = calls.filter(({ kind }) => kind === "start");
const keys = new Set(starts.map(({ headers }) => headers["idempotency-key"]));
const green = answer.ends === "ok" && jobs.length === 24 && starts.length === 24 && keys.size === 24;
console.log(
  `${green ? "ok " : "RED"}  24 jobs at once in ${answer.processes ?? 0} processes: ${jobs.length} jobs, ${starts.length} starts, ${keys.size} repeat keys${green ? "" : `\n${JSON.stringify(answer.wrong, null, 1)}`}`,
);
process.exit(green ? 0 : 1);
