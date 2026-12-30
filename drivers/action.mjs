// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The driver of the GitHub Action. Reads one scenario as one line of JSON, runs the Action's own file as a runner does, and
// writes one line of JSON back:
//
//   NOVITORA_PACKAGES=<folder with action.yml and dist> node drivers/action.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
const HOME = resolve(process.env.NOVITORA_PACKAGES ?? ".");

/** The inputs of action.yml with their defaults, as a runner hands them over. */
const HEAD = /^ *([a-z-]+):/;
const defaults = Object.fromEntries(
  readFileSync(join(HOME, "action.yml"), "utf8")
    .split(/^outputs:/m)[0]
    .split(/^inputs:/m)[1]
    .split(/\n(?= {2}[a-z-]+:)/)
    .filter((text) => text.trim())
    .map((text) => [HEAD.exec(text.trim())[1], /^ +default: *"?([^"\n]*)"?$/m.exec(text)?.[1] ?? ""]),
);
const lines = (object = {}) =>
  Object.entries(object)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
/** The inputs for a scenario that is written for every client. */
const usual = {
  tool: run.tool,
  files: (run.files ?? [run.file]).filter(Boolean).join("\n"),
  to: run.to,
  options: lines(run.options),
  "file-fields": lines(run.more_files),
  together: run.files ? "true" : undefined,
  "output-dir": run.save_to,
};
const inputs = {
  ...defaults,
  "api-key": client.api_key ?? given.api_key,
  "base-url": given.base_url + (client.base_url_ends ?? ""),
};
for (const [name, value] of Object.entries(run.inputs ?? usual)) {
  if (["API-KEY", "BASE-URL"].includes(name.toUpperCase())) {
    console.error(`This driver gives ${name} itself, a whole address of this machine and a key that works there.`);
    process.exit(2);
  }
  if (value !== undefined) inputs[name] = value;
}

const place = mkdtempSync(join(tmpdir(), "action-"));
const files = Object.fromEntries(["GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY"].map((name) => [name, join(place, name)]));
for (const path of Object.values(files)) writeFileSync(path, "");
const began = performance.now();
const child = spawn(process.execPath, [join(HOME, "dist", "index.mjs")], {
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    ...run.env,
    ...files,
    ...Object.fromEntries(Object.entries(inputs).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value])),
    GITHUB_WORKSPACE: process.cwd(),
    // The folder of a runner for what is thrown away after the job.
    RUNNER_TEMP: place,
    GITHUB_ACTIONS: "true",
    GITHUB_ACTION_REF: "v1",
  },
});
process.on("SIGINT", () => {});
let out = "";
child.stdout.on("data", (text) => {
  out += text;
});
child.stderr.on("data", (text) => process.stderr.write(text));
child.on("close", (exit, signal) => {
  const written = readFileSync(files.GITHUB_OUTPUT, "utf8");
  const outputs = Object.fromEntries(
    [...written.matchAll(/^([\w-]+)<<(\S+)\n([\s\S]*?)\n?\2$/gm)].map(([, name, , value]) => [name, value]),
  );
  let jobs = [];
  try {
    jobs = JSON.parse(outputs.json);
  } catch {
    // It ended before it wrote its list.
  }
  const wrong = jobs.find((one) => one.error);
  const result = {
    ends: exit === 0 ? "ok" : "error",
    exit,
    signal,
    code: wrong?.error.code ?? undefined,
    message: wrong?.error.message ?? /::error[^:]*::(.*)/.exec(out)?.[1],
    request_id: wrong?.error.request_id ?? undefined,
    job: jobs.find((one) => one.job_id)?.job_id,
    job_status: jobs[0]?.status,
    entries: jobs.length,
    saved: (outputs.paths ?? "").split("\n").filter(Boolean),
    // A runner takes these lines for itself, and hides what they name from everybody.
    masked: [...out.matchAll(/^::add-mask::(.*)$/gm)].map(([, text]) => text).includes(inputs["api-key"]) || undefined,
    said: `${out.replace(/^::add-mask::.*\n?/gm, "")}\n${written}\n${readFileSync(files.GITHUB_STEP_SUMMARY, "utf8")}`.slice(
      0,
      20_000,
    ),
    ms: Math.round(performance.now() - began),
  };
  rmSync(place, { recursive: true, force: true });
  console.log(JSON.stringify(result));
  process.exit(0);
});
