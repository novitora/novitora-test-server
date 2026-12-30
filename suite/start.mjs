#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/**
 * The one command: every client through every scenario, in a container that has no network.
 *
 *   node suite/start.mjs [the options of suite/run.mjs]
 *   --script <file>        another program of this folder than run.mjs
 *
 * What a customer gets lies in packages/ (suite/prepare.mjs puts it there), or where --packages says. The breaks have a
 * folder of their own, packages-for-breaks/, because each of them is written for one version.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { image } from "./image.mjs";

const ROOT = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const take = (name, usual) => {
  const at = args.indexOf(name);
  return at < 0 ? usual : args.splice(at, 2)[1];
};
const script = take("--script", "run.mjs");
const server = take("--server");
const isAboutBreaks = script === "breaks.mjs";
const packages = resolve(take("--packages", join(ROOT, isAboutBreaks ? "packages-for-breaks" : "packages")));
if (!existsSync(packages)) {
  console.error(
    `There is nothing to try in ${packages}. Fetch it: node suite/prepare.mjs${isAboutBreaks ? " --for-breaks" : ""}`,
  );
  process.exit(2);
}
if (server && !existsSync(join(server, "main.mjs"))) {
  console.error(`There is no test server in ${server}: a folder with main.mjs is needed.`);
  process.exit(2);
}
const { status } = spawnSync(
  "docker",
  [
    ...[
      "run",
      "--rm",
      "--init",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
    ],
    // Never root: who has no number, as on Windows, or the number 0, is nobody in there.
    ...["--user", process.getuid?.() ? `${process.getuid()}:${process.getgid() || 65534}` : "65534:65534"],
    ...["--memory", "8g", "--pids-limit", "4096"],
    ...["--tmpfs", "/tmp:exec,mode=1777,size=4g", "--tmpfs", "/small:mode=1777,size=128k"],
    ...["-v", `${ROOT}:/suite:ro`, "-v", `${packages}:/packages:ro`, "-w", "/suite"],
    ...(server ? ["-v", `${resolve(server)}:/server:ro`] : []),
    ...[
      image(),
      "node",
      `suite/${script}`,
      "--packages",
      "/packages",
      ...(server ? ["--server", "/server"] : []),
      ...args,
    ],
  ],
  { stdio: "inherit" },
);
process.exit(status ?? 1);
