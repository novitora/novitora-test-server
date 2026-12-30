// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The container for Linux: built once from the Dockerfile, and again when that has changed.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
export const image = () => {
  const mark = createHash("sha256")
    .update(readFileSync(join(ROOT, "Dockerfile")))
    .digest("hex")
    .slice(0, 12);
  const name = `novitora-test-suite:${mark}`;
  if (spawnSync("docker", ["image", "inspect", name], { stdio: "ignore" }).status !== 0)
    execFileSync("docker", ["build", "-q", "-t", name, ROOT], { stdio: ["ignore", "ignore", "inherit"] });
  return name;
};
