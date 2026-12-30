#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/**
 * Puts what a customer gets into packages/: never the source folder. This step needs the network, and runs nothing of what
 * it fetches; the scenarios run afterwards without a network.
 *
 *   node suite/prepare.mjs                                the newest published versions of all four packages
 *   node suite/prepare.mjs --node 1.7.0 --python 1.7.0    these versions, and only these packages
 *   node suite/prepare.mjs --from <folder>                packed files that lie there: novitora-sdk-*.tgz, novitora-*.tgz,
 *                                                         *.whl, action.yml beside dist/index.mjs
 *   node suite/prepare.mjs --for-breaks                   the versions that breaks.json is written for, into
 *                                                         packages-for-breaks/
 *   --to <folder>                                         another place than packages/
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { image } from "./image.mjs";

const NAMES = {
  node: "@novitora/sdk",
  cli: "novitora",
  python: "novitora",
  action: "novitora/novitora-convert-action",
};
const { values: asked } = parseArgs({
  options: {
    from: { type: "string" },
    to: { type: "string" },
    "for-breaks": { type: "boolean" },
    ...Object.fromEntries(Object.keys(NAMES).map((name) => [name, { type: "string" }])),
  },
});
const ROOT = join(import.meta.dirname, "..");
if (asked["for-breaks"]) Object.assign(asked, JSON.parse(readFileSync(join(ROOT, "breaks.json"), "utf8")).versions);
const TO = resolve(asked.to ?? join(ROOT, asked["for-breaks"] ? "packages-for-breaks" : "packages"));
const run = (program, args, options = {}) => {
  // On Windows npm is no program but a script, which comes with Node.js and is started by it.
  const isScript = program === "npm" && process.platform === "win32";
  const npm = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return execFileSync(isScript ? process.execPath : program, isScript ? [npm, ...args] : args, {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    ...options,
  });
};

/** What was asked for, by package: a version, or a packed file. */
const wanted = () => {
  if (asked.from) {
    const files = readdirSync(asked.from);
    const file = (pattern) => files.filter((one) => pattern.test(one)).map((one) => resolve(asked.from, one));
    const found = {
      node: file(/^novitora-sdk-.*\.tgz$/),
      cli: file(/^novitora-\d.*\.tgz$/),
      python: file(/^novitora-.*\.whl$/),
      action:
        files.includes("action.yml") && existsSync(join(asked.from, "dist", "index.mjs")) ? [resolve(asked.from)] : [],
    };
    for (const [name, all] of Object.entries(found))
      if (all.length > 1)
        throw new Error(
          `${asked.from} has several packages for ${name}: ${all.map((one) => basename(one)).join(", ")}`,
        );
    return Object.entries(found).flatMap(([name, all]) => all.map((one) => [name, one]));
  }
  const named = Object.keys(NAMES).filter((name) => asked[name]);
  return (named.length ? named : Object.keys(NAMES)).map((name) => [name, asked[name] ?? "latest"]);
};
const isFile = (what) => existsSync(what);

const npm = (name) => (what, folder) => {
  writeFileSync(join(folder, "package.json"), JSON.stringify({ private: true }));
  // Two days old at least is what people wait for; here the newest is wanted on purpose.
  run(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--min-release-age=0",
      isFile(what) ? resolve(what) : `${name}@${what}`,
    ],
    { cwd: folder },
  );
  return JSON.parse(readFileSync(join(folder, "node_modules", name, "package.json"), "utf8")).version;
};
const python = (what, folder) => {
  const packed = isFile(what);
  const named = (file) =>
    packed ? `${file}[public-keys]` : `novitora[public-keys]${what === "latest" ? "" : `==${what}`}`;
  const pip = [
    "-m",
    "pip",
    "install",
    "-q",
    "--disable-pip-version-check",
    "--no-cache-dir",
    "--root-user-action=ignore",
    "--only-binary=:all:",
  ];
  // On Linux in the container where it runs later, so that it gets the files for that system.
  if (process.platform === "linux")
    run("docker", [
      ...["run", "--rm", "--user", `${process.getuid()}:${process.getgid()}`, "-e", "HOME=/tmp", "-v", `${folder}:/to`],
      ...(packed ? ["-v", `${resolve(what, "..")}:/from:ro`] : []),
      ...[image(), "python", ...pip, "--target", "/to", named(`/from/${basename(what)}`)],
    ]);
  else run("python3", [...pip, "--target", folder, named(resolve(what))]);
  return /^novitora-(.*)\.dist-info$/.exec(readdirSync(folder).find((one) => /^novitora-.*\.dist-info$/.test(one)))[1];
};
/** "v1" moves with each release. This is the version whose commit it points to now. */
const newestAction = () => {
  const tags = run("git", ["ls-remote", "--tags", `https://github.com/${NAMES.action}`]);
  // A tag with a text of its own has a second line, "v1^{}", and that one names the commit.
  const commits = new Map(
    [...tags.matchAll(/^(\w+)\trefs\/tags\/(.+?)(?:\^\{\})?$/gm)].map(([, commit, tag]) => [tag, commit]),
  );
  const version = [...commits.keys()].find(
    (tag) => /^v\d+\.\d+\.\d+$/.test(tag) && commits.get(tag) === commits.get("v1"),
  );
  if (!version) throw new Error(`No version of ${NAMES.action} is where "v1" is.`);
  return version;
};
const action = (what, folder) => {
  if (isFile(what)) {
    for (const one of ["action.yml", "dist"]) cpSync(join(what, one), join(folder, one), { recursive: true });
    return "packed";
  }
  const version = what === "latest" ? newestAction() : what;
  const address = `https://codeload.github.com/${NAMES.action}/tar.gz/refs/tags/${version}`;
  const place = mkdtempSync(join(tmpdir(), "action-"));
  try {
    run("curl", ["-fsSL", "--max-time", "60", "-o", join(place, "action.tgz"), address]);
    run("tar", ["-xzf", "action.tgz", "--strip-components=1"], { cwd: place });
    for (const one of ["action.yml", "dist"]) cpSync(join(place, one), join(folder, one), { recursive: true });
  } finally {
    rmSync(place, { recursive: true });
  }
  return version;
};
const PREPARE = { node: npm(NAMES.node), cli: npm(NAMES.cli), python, action };

mkdirSync(TO, { recursive: true });
const all = wanted();
if (!all.length) throw new Error(`There is no package of ours in ${asked.from}.`);
// The old ones go first, all of them: when one cannot be fetched, no old package is tried in the place of a new one.
for (const [name] of all) rmSync(join(TO, name), { recursive: true, force: true });
for (const [name, what] of all) {
  const folder = join(TO, name);
  mkdirSync(folder);
  const version = PREPARE[name](what, folder);
  writeFileSync(join(folder, "version.txt"), `${version}\n`);
  console.log(`${name}: ${NAMES[name]} ${version}`);
}
