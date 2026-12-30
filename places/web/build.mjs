// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/web/build.mjs <place> <folder with node_modules> <empty folder>
// Makes a customer's page or function ready for a place without a disk, with the tool that people use there:
//   chromium, firefox, webkit          the page as it is, our library through an import map
//   esbuild, webpack, vite, rollup, parcel   the page as one file
//   workers, workers-nodejs            a Worker bundled by wrangler, without and with nodejs_compat
//   supabase                           nothing to bundle
//   jsdom                              a test for Jest, after a first one without any fetch
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [place, packages, to] = process.argv.slice(2);
if (!to) throw new Error("Usage: node places/web/build.mjs <place> <folder with node_modules> <empty folder>");
const WEB = fileURLToPath(new URL(".", import.meta.url));
const out = resolve(to);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error(`${out} is not empty`);
for (const file of ["steps.mjs", "page.mjs", "worker.mjs", "edge.ts", "page.test.cjs", "load.test.cjs"])
  cpSync(join(WEB, file), join(out, file));
symlinkSync(join(resolve(packages), "node_modules"), join(out, "node_modules"), "junction");
writeFileSync(join(out, "package.json"), '{ "name": "customer", "private": true }\n');
const tools = createRequire(join(WEB, "../tools/x.js"));
/** A tool that has no `require`. On Windows only an address can be imported, not a path. */
const load = (name) => import(pathToFileURL(tools.resolve(name)).href);
const bin = (name) => {
  const file = tools.resolve(`${name}/package.json`);
  const { bin: all } = JSON.parse(readFileSync(file, "utf8"));
  return join(file, "..", typeof all === "string" ? all : all[name]);
};
const start = (name, args) => {
  try {
    execFileSync(process.execPath, [bin(name), ...args], {
      cwd: out,
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", PARCEL_WORKERS: "0", CI: "1" },
    });
  } catch (error) {
    console.error(`${name} failed\n${error.stderr}`);
    process.exit(1);
  }
};
const page = join(out, "page.mjs");
const one = join(out, "built.js");
const html = (script) => `<!doctype html><meta charset="utf-8"><title>customer</title>${script}`;
const inOneFile = {
  esbuild: () =>
    tools("esbuild").build({ entryPoints: [page], bundle: true, minify: true, outfile: one, logLevel: "error" }),
  webpack: () =>
    new Promise((done, stop) =>
      tools("webpack")(
        { mode: "production", entry: page, output: { path: out, filename: "built.js" } },
        (error, stats) =>
          error || stats.hasErrors() ? stop(error ?? new Error(stats.toString("errors-only"))) : done(),
      ),
    ),
  vite: async () =>
    (await load("vite"))
      .build({
        root: out,
        logLevel: "error",
        build: { outDir: "vite", rollupOptions: { input: page, output: { entryFileNames: "built.js" } } },
      })
      .then(() => cpSync(join(out, "vite/built.js"), one)),
  rollup: async () => {
    const { rollup } = await load("rollup");
    const { default: find } = await load("@rollup/plugin-node-resolve");
    await (await rollup({ input: page, plugins: [find({ browser: true })] })).write({ file: one, format: "iife" });
  },
  parcel: () => {
    start("parcel", ["build", "page.mjs", "--dist-dir", "parcel", "--no-cache", "--no-source-maps"]);
    cpSync(join(out, "parcel/page.js"), one);
  },
};
if (inOneFile[place]) {
  await inOneFile[place]();
  if (!existsSync(one)) throw new Error(`${place} made no file`);
  writeFileSync(join(out, "index.html"), html('<script type="module" src="/built.js"></script>'));
} else if (["chromium", "firefox", "webkit"].includes(place)) {
  const { exports } = JSON.parse(readFileSync(join(out, "node_modules/@novitora/sdk/package.json"), "utf8"));
  const map = { imports: { "@novitora/sdk": `/node_modules/@novitora/sdk/${exports["."].import.default.slice(2)}` } };
  writeFileSync(
    join(out, "index.html"),
    html(`<script type="importmap">${JSON.stringify(map)}</script><script type="module" src="/page.mjs"></script>`),
  );
} else if (place.startsWith("workers")) {
  writeFileSync(
    join(out, "wrangler.json"),
    JSON.stringify({
      name: "customer",
      main: "worker.mjs",
      compatibility_date: "2026-12-01",
      compatibility_flags: place === "workers" ? ["no_nodejs_compat", "no_nodejs_compat_v2"] : ["nodejs_compat"],
    }),
  );
  start("wrangler", ["deploy", "--dry-run", "--outdir", "worker"]);
} else if (place === "jsdom") {
  writeFileSync(
    join(out, "steps.cjs"),
    tools("esbuild").transformSync(readFileSync(join(WEB, "steps.mjs"), "utf8"), { format: "cjs" }).code,
  );
  const config = (name, environment, test) =>
    writeFileSync(
      join(out, name),
      JSON.stringify({
        testEnvironment: tools.resolve(environment),
        testMatch: [`**/${test}`],
        transform: {},
        watchman: false,
      }),
    );
  config("jest.config.json", "jest-fixed-jsdom", "page.test.cjs"); // jsdom with the fetch of Node.js, which people take for this
  config("plain.config.json", "jest-environment-jsdom", "load.test.cjs");
  start("jest", ["--config", "plain.config.json", "--runInBand", "--no-cache"]);
} else if (place !== "supabase") throw new Error(`nobody knows the place ${place}`);
