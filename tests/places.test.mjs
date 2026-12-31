// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The list of what we support holds together, and what the READMEs say comes from it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const PLACES = join(import.meta.dirname, "..", "places");
const read = (name) => JSON.parse(readFileSync(join(PLACES, name), "utf8"));
const places = read("places.json");
const start = (program, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(PLACES, program), ...args], {
    encoding: "utf8",
  });
  return { status, said: stdout + stderr };
};
const folder = mkdtempSync(join(tmpdir(), "places-test-"));
after(() => rmSync(folder, { recursive: true }));

test("every image is pinned, and every version has one", () => {
  const all = (one) => (typeof one === "string" ? [one] : Object.values(one).flatMap(all));
  const { "//": _, ...images } = places.images;
  for (const image of all(images)) assert.match(image, /@sha256:[0-9a-f]{64}$/);
  for (const version of places.node.versions) assert.ok(images.node[version], `no image for Node.js ${version}`);
  for (const version of places.python.versions) assert.ok(images.python[version], `no image for Python ${version}`);
  assert.ok(
    places.node.versions[0].startsWith(places.node.least),
    "the oldest Node.js that we name is the one that is tried",
  );
});

test("the browsers of the image are those that the tools start", () => {
  const { dependencies } = read("tools/package.json");
  assert.ok(places.images.browsers.includes(`:v${dependencies.playwright}-`));
  for (const version of Object.values(dependencies)) assert.match(version, /^(npm:typescript@)?\d+\.\d+\.\d+$/);
});

test("a known fault has the name of something that is tried", () => {
  mkdirSync(join(folder, "none"), { recursive: true });
  writeFileSync(
    join(folder, "none", "installed.json"),
    JSON.stringify({ node: {}, python: { pythons: places.python.versions } }),
  );
  const { "//": _, ...known } = read("known-red.json");
  const names = [
    ...places.web.map(({ name }) => name),
    "source maps",
    ...["Node.js 26", "Bun", "Deno"].map((one) => `big files in ${one}`),
    ...["node", "cli", "python", "action"].map((one) => `the README of ${one}`),
  ];
  if (process.platform === "linux")
    names.push(
      ...start("run.mjs", join(folder, "none"), "--list")
        .said.split("\n")
        .map((line) => line.replace(/ on Linux$/, "")),
    );
  for (const [name, why] of Object.entries(known))
    assert.ok(names.includes(name) && why.length > 20, `nothing is called "${name}"`);
});

test("a README says what the tests do, or the check is red", () => {
  const page = join(folder, "README.md");
  for (const whose of ["node", "cli", "python", "action"]) {
    writeFileSync(page, "# Ours\n\n<!-- places -->\nNode.js 4\n<!-- /places -->\n\nMore.\n");
    assert.equal(start("readme.mjs", whose, page, "--check").status, 1);
    assert.equal(start("readme.mjs", whose, page).status, 0);
    assert.equal(start("readme.mjs", whose, page, "--check").status, 0);
    const text = readFileSync(page, "utf8");
    assert.ok(
      text.startsWith("# Ours\n\n<!-- places -->\n") &&
        text.endsWith("<!-- /places -->\n\nMore.\n") &&
        !text.includes("Node.js 4"),
    );
  }
  writeFileSync(page, "# Ours\n");
  assert.equal(start("readme.mjs", "node", page).status, 1);
});

test("single-package runs work with only that package in installed.json", () => {
  const onlyNode = join(folder, "only-node");
  mkdirSync(join(onlyNode, "node/node_modules/@novitora/sdk"), { recursive: true });
  writeFileSync(join(onlyNode, "installed.json"), JSON.stringify({ node: {} }));
  const listed = start("run.mjs", onlyNode, "--for", "node", "--list");
  assert.equal(listed.status, 0, listed.said);
  assert.match(listed.said, /Node\.js 26/);
  assert.doesNotMatch(listed.said, /Python/);
  writeFileSync(
    join(onlyNode, "node/node_modules/@novitora/sdk/README.md"),
    "# Ours\n<!-- places -->\n<!-- /places -->\n",
  );
  assert.equal(start("readme.mjs", "node", join(onlyNode, "node/node_modules/@novitora/sdk/README.md")).status, 0);
  const installedCheck = start("readme.mjs", "--installed", onlyNode, "--only", "node");
  assert.equal(installedCheck.status, 0, installedCheck.said);
  assert.match(installedCheck.said, /ok\s+the README of node/);
  writeFileSync(join(onlyNode, "node/node_modules/@novitora/sdk/README.md"), "# Ours\n");
  const withoutList = start("readme.mjs", "--installed", onlyNode, "--only", "node");
  assert.equal(withoutList.status, 1, withoutList.said);
  assert.match(withoutList.said, /FAILED the README of node has no list/);
  assert.equal(start("size.mjs", onlyNode, "--only", "action", "--json").status, 0);
});
