#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/readme.mjs <node|python|cli|action> <README.md> [--check]
//        node places/readme.mjs --installed <folder made by packages.mjs> [--only node|python|cli|action]
// Writes what we support into the README of a package, from the list that the tests go through. The README has the lines
// "<!-- places -->" and "<!-- /places -->", and the text between them is ours. --check changes nothing, and ends with 1
// when the README says something else than the tests do. --installed checks the pages of all four packages as they went
// out, as far as they have the list.
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, flags, isGreen, isKnown, places } from "./lib.mjs";

const {
  rest: [name, path, ...more],
  options,
} = flags(process.argv.slice(2), ["installed", "only"], ["check"]);
const list = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
const SYSTEMS = { linux: "Linux", macos: "macOS", windows: "Windows" };
const systems = ({ systems: all }) => list(all.map((one) => SYSTEMS[one] ?? fail(`nobody knows the system ${one}`)));
const nodes = list([places.node.least, ...places.node.versions.slice(1)]);
const pages = places.web.filter(({ image, bundler }) => image === "browsers" && !bundler).map((one) => one.name);
const bundlers = places.web.filter(({ bundler }) => bundler).map((one) => one.name);
const functions = places.web
  .filter(({ image, place }) => image !== "browsers" && !["jsdom", "workers-nodejs"].includes(place))
  .map((one) => one.name);
const onAlpine = (what) => list(Object.keys(places.images[`${what}-alpine`]));
const TEXTS = {
  node: () => `Tested as it is published, on:

- Node.js ${nodes} on ${systems(places.node)}, and ${onAlpine("node")} on Alpine Linux
- ${list([...places.also, ...functions])}
- web pages in ${list(pages)}
- pages made by ${list(bundlers)}
- Jest with jsdom when it has a \`fetch\``,
  python: () => `Tested as it is published, on:

- Python ${list(places.python.versions)} on ${systems(places.python)}, with and without \`asyncio\`
- Python ${onAlpine("python")} on Alpine Linux
- the oldest and the newest versions of the packages it needs
- servers on Linux that split into processes: ${list(places.servers.map((one) => one.name))}`,
  cli: () =>
    `Tested as it is published, with Node.js ${nodes} on ${systems(places.node)}, and ${onAlpine("node")} on Alpine Linux.`,
  action: () => `Tested on ${systems(places.action)}, and inside of a container.`,
};
const [START, END] = ["<!-- places -->", "<!-- /places -->"];
/** The page as it should be, or null when it does not have the two lines, once each. */
const written = (is, whose) => {
  const [from, to] = [is.indexOf(START), is.indexOf(END)];
  if (from < 0 || to < from || is.indexOf(START, from + 1) >= 0) return null;
  return `${is.slice(0, from + START.length)}\n\n${TEXTS[whose]()}\n\n${is.slice(to)}`;
};

if (options.installed) {
  if (options.only && !TEXTS[options.only]) fail(`--only takes ${Object.keys(TEXTS).join(", ")}`);
  const inside = {
    node: () => "node/node_modules/@novitora/sdk/README.md",
    cli: () => "cli/node_modules/novitora/README.md",
    action: () => "action/README.md",
    python: () =>
      globSync("python/*-newest/novitora-*.dist-info/METADATA", { cwd: options.installed }).sort().at(-1) ??
      fail("python is not installed"),
  };
  const chosen = options.only ? [options.only] : Object.keys(inside);
  let wrong = 0;
  for (const whose of chosen) {
    const is = readFileSync(join(options.installed, inside[whose]()), "utf8").replaceAll("\r\n", "\n");
    const label = `the README of ${whose}`;
    const should = written(is, whose);
    if (should === null) {
      console.log(`none   ${label} has no such list`);
      continue;
    }
    const right = should === is;
    const known = !right && isKnown(label, whose);
    if (right) isGreen(label);
    else if (!known) wrong++;
    console.log(
      `${right ? "ok    " : known ? "known " : "FAILED"} ${label}${right ? " says what the tests do" : " does not say what the tests do"}`,
    );
  }
  if (wrong) fail(`write it: node places/readme.mjs <package> <README.md>`);
  process.exit(0);
}
if (!TEXTS[name] || !path || more.length)
  fail(`Usage: node places/readme.mjs <${Object.keys(TEXTS).join("|")}> <README.md> [--check]`);
const is = readFileSync(path, "utf8");
const should = written(is, name) ?? fail(`${path} needs the lines ${START} and ${END}, once each`);
if (should === is) console.log(`${path} says what the tests do`);
else if (options.check)
  fail(`${path} does not say what the tests do. Write it: node places/readme.mjs ${name} ${path}`);
else {
  writeFileSync(path, should);
  console.log(`${path} is written`);
}
