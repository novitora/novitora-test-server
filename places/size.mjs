// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/size.mjs <folder made by packages.mjs> [--only node|cli|python|action] [--json]
// Weighs what a customer downloads and what a visitor of a web page downloads, against the limits in places.json. Growing
// past a limit takes somebody who raises the number there and says why. It also refuses files that nobody can use: a
// source map whose source is not in the package leads nowhere.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { fail, flags, HERE, isGreen, isKnown, places } from "./lib.mjs";

const { rest, options } = flags(process.argv.slice(2), ["only"], ["json"]);
if (options.only && !["node", "cli", "python", "action"].includes(options.only))
  fail("--only takes node, cli, python or action");
const want = (one) => !options.only || options.only === one;
const packages = resolve(rest[0] ?? fail("name the folder made by packages.mjs"));
const sdk = join(packages, "node/node_modules/@novitora/sdk");
const { node, cli, python } = JSON.parse(readFileSync(join(packages, "installed.json"), "utf8"));

const filesOf = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name))
    .filter((one) => !one.slice(folder.length).includes("node_modules"));
const weigh = (folder) => filesOf(folder).reduce((sum, one) => sum + statSync(one).size, 0);

/** What a page that uses the client loads at once. A part that the library fetches only when it is needed is not in it. */
const weighPage = async (folder) => {
  const { rolldown } = await import(pathToFileURL(createRequire(join(HERE, "tools/package.json")).resolve("rolldown")));
  // Only its place is there, no file: from it the bundler finds the package that is installed in this folder.
  const page = join(folder, "page.mjs");
  const text = 'import { Novitora } from "@novitora/sdk"; globalThis.novitora = new Novitora({ apiKey: "x" });';
  const plugin = {
    name: "page",
    resolveId: (id) => (id === page ? id : null),
    load: (id) => (id === page ? text : null),
  };
  try {
    const bundle = await rolldown({ input: page, plugins: [plugin], platform: "browser", logLevel: "silent" });
    const { output } = await bundle.generate({ format: "esm", minify: true });
    await bundle.close();
    const loaded = new Set([output.find((one) => one.isEntry)]);
    for (const one of loaded)
      for (const name of one.imports)
        loaded.add(output.find((other) => other.fileName === name) ?? fail(`a page cannot load "${name}"`));
    return [...loaded].reduce((sum, { code }) => sum + gzipSync(code, { level: 9 }).length, 0);
  } catch (error) {
    fail(`the part for web pages cannot be bundled: ${error.message}`);
  }
};

const measured = {};
if (want("node")) {
  if (!node?.file) fail("node is not installed");
  measured["web page, zipped"] = await weighPage(join(packages, "node"));
  measured["@novitora/sdk, packed"] = statSync(node.file).size;
  measured["@novitora/sdk, installed"] = weigh(sdk);
}
if (want("cli")) {
  if (!cli?.file) fail("cli is not installed");
  measured["novitora (npm), packed"] = statSync(cli.file).size;
}
if (want("python")) {
  if (!python?.file) fail("python is not installed");
  measured["novitora (PyPI), packed"] = statSync(python.file).size;
}
const wrong = [];
let lostMaps = 0;
for (const [what, bytes] of Object.entries(measured)) {
  const limit = places.size[what] ?? fail(`places.json has no limit for "${what}"`);
  if (bytes > limit) wrong.push(`${what} is ${bytes} bytes, more than the ${limit} that places.json allows`);
  if (!options.json)
    console.log(
      `${bytes > limit ? "FAILED" : "ok    "} size: ${what} ${(bytes / 1024).toFixed(1)} KB of ${(limit / 1024).toFixed(1)} KB`,
    );
}
for (const [whose, folder] of [
  ["node", sdk],
  ["cli", join(packages, "cli/node_modules/novitora")],
].filter(([whose]) => want(whose))) {
  const lost = filesOf(folder)
    .filter((one) => one.endsWith(".map"))
    .filter((one) => {
      const map = JSON.parse(readFileSync(one, "utf8"));
      return (
        !map.sourcesContent &&
        !map.sources.every((source) => existsSync(join(dirname(one), map.sourceRoot ?? "", source)))
      );
    });
  lostMaps += lost.length;
  if (lost.length && isKnown("source maps", whose))
    console.log(`known  size: ${lost.length} source maps lead to files that are not in the package`);
  else if (lost.length)
    wrong.push(
      `${lost.length} source maps in ${folder.split("node_modules/")[1]} lead to files that are not in the package, ${Math.round(lost.reduce((sum, one) => sum + statSync(one).size, 0) / 1024)} KB`,
    );
}
if (!lostMaps) isGreen("source maps");
if (options.json) console.log(JSON.stringify(measured));
if (wrong.length) fail(`size:\n  ${wrong.join("\n  ")}`);
