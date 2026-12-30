#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Puts the server of this repository into the package. There is only one: ../server.
//
// Usage: node for-node/build.mjs     writes for-node/server/ and the licence, and takes away what was there
import { copyFileSync, cpSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

const HERE = import.meta.dirname;
const NOT_NEEDED = new Set(["update.mjs", "README.md"]);

rmSync(join(HERE, "server"), { recursive: true, force: true });
cpSync(join(HERE, "../server"), join(HERE, "server"), {
  recursive: true,
  filter: (path) => !NOT_NEEDED.has(basename(path)),
});
copyFileSync(join(HERE, "../LICENSE"), join(HERE, "LICENSE"));
copyFileSync(join(HERE, "index.d.mts"), join(HERE, "index.d.cts"));
