#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/newest.mjs
// Raises what places/tools/ pins to the newest versions of today, for the weekly run: what customers will install next
// week. It changes the working copy. The browsers' image follows the version of Playwright.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HERE } from "./lib.mjs";

const tools = join(HERE, "tools");
const file = join(tools, "package.json");
const about = JSON.parse(readFileSync(file, "utf8"));
// The old compiler stays old: it is there for the customers who have not moved. @types/node belongs to it.
const STAY = new Set(["typescript", "typescript-7", "@types/node"]);
const names = Object.keys(about.dependencies).filter((name) => !STAY.has(name));
const npm = (...args) =>
  execFileSync("npm", args, {
    cwd: tools,
    stdio: ["ignore", "ignore", "inherit"],
    shell: process.platform === "win32",
  });
npm(
  "install",
  "--save-exact",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--min-release-age=0",
  ...names.map((name) => `${name}@latest`),
);
npm(
  "install",
  "--save-exact",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--min-release-age=0",
  "typescript-7@npm:typescript@latest",
);
const now = JSON.parse(readFileSync(file, "utf8")).dependencies;
const python = join(tools, "python.txt");
writeFileSync(python, readFileSync(python, "utf8").replace(/==.*/g, ""));
const list = join(HERE, "places.json");
writeFileSync(
  list,
  readFileSync(list, "utf8").replace(/playwright:v[\d.]+-noble@sha256:\w+/, `playwright:v${now.playwright}-noble`),
);
for (const name of names)
  if (now[name] !== about.dependencies[name]) console.log(`${name} ${about.dependencies[name]} -> ${now[name]}`);
