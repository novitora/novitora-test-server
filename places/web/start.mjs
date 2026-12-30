// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/web/start.mjs <place> <folder with node_modules> [options of suite/run.mjs]
// Builds a customer's page or function for a place without a disk, and takes it through the scenarios of the suite.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [place, packages, ...options] = process.argv.slice(2);
const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const start = (...args) => {
  const { status } = spawnSync(process.execPath, args, { stdio: "inherit" });
  return status ?? 1;
};
const home = mkdtempSync(join(tmpdir(), "place-"));
const built = join(home, "built");
let code = start(file("build.mjs"), place, packages, built);
if (code === 0) {
  // The suite gives a driver no settings of ours, so where the browsers lie goes along in a file.
  writeFileSync(join(built, "place.json"), JSON.stringify({ browsers: process.env.PLAYWRIGHT_BROWSERS_PATH }));
  if (process.env.PLACES_SDK) cpSync(process.env.PLACES_SDK, join(built, "sdk.tgz"));
  // In a place that has no Node.js of its own, this one needs its libraries.
  const libraries = process.env.LD_LIBRARY_PATH ? `env LD_LIBRARY_PATH=${process.env.LD_LIBRARY_PATH} ` : "";
  code = start(
    file("../../suite/run.mjs"),
    "--client",
    "node",
    "--packages",
    packages,
    "--with",
    `${libraries}${process.execPath} ${file("driver.mjs")} ${place} ${built}`,
    ...options,
  );
}
rmSync(home, { recursive: true, force: true });
process.exit(code);
