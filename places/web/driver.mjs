// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/web/driver.mjs <place> <folder from build.mjs> [anything] < one scenario as one line of JSON
// Takes a scenario of the suite through our library in a place without a disk: it hands the files over, saves what comes
// back, and prints the same line of JSON as drivers/node.mjs. suite/run.mjs starts it with --with.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, extname, join, normalize, sep } from "node:path";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";

const [place, folder] = process.argv.slice(2);
const scenario = JSON.parse(readFileSync(0, "utf8"));
if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(scenario.base_url) || scenario.client) {
  console.error("This driver takes a whole address of this machine, and no other settings.");
  process.exit(2);
}
const tools = createRequire(fileURLToPath(new URL("../tools/x.js", import.meta.url)));
const { run } = scenario;
const files = run.file ? { [run.file]: readFileSync(run.file).toString("base64") } : {};
const given = { base_url: scenario.base_url, key: scenario.api_key, run, files };

/** A page never gets a key: its server makes a pass and gives the page the token, as our README says. */
const pass = async () => {
  if (!run.tool) return;
  const answer = await fetch(`${scenario.base_url}/v1/passes`, {
    method: "POST",
    headers: { authorization: `Bearer ${scenario.api_key}`, "content-type": "application/json" },
    body: JSON.stringify({ tools: [run.tool], max_credits: 5 }),
  });
  given.key = (await answer.json()).token ?? "";
  if (!given.key) throw new Error(`the test server gave no pass: ${answer.status}`);
};

const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
};
/** When the package got to work: a browser's own start says nothing about it. */
let began = performance.now();
const inBrowser = (name) => async () => {
  await pass();
  const port = await listen(
    http.createServer((request, response) => {
      const path = normalize(request.url === "/" ? "/index.html" : request.url.split("?")[0]);
      try {
        if (path.split(sep).includes("..")) throw new Error("outside");
        const file = readFileSync(join(folder, path));
        response.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" }).end(file);
      } catch {
        response.writeHead(404).end();
      }
    }),
  );
  const { browsers } = JSON.parse(readFileSync(join(folder, "place.json"), "utf8"));
  if (browsers) process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
  const browser = await tools("playwright")[name].launch();
  const tab = await browser.newPage();
  const said = [];
  tab.on("pageerror", (error) => said.push(String(error)));
  await tab.goto(`http://127.0.0.1:${port}/`);
  await tab
    .waitForFunction(() => globalThis.takeThrough, null, { timeout: 15_000 })
    .catch(() => {
      throw new Error(`the page did not load: ${said.join(" | ")}`);
    });
  began = performance.now();
  return tab.evaluate((one) => globalThis.takeThrough(one), given);
};

const ask = async (address) => {
  const answer = await fetch(address, { method: "POST", body: JSON.stringify(given) });
  const text = await answer.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${place} answered ${answer.status}: ${text.slice(0, 2000)}`);
  }
};
const freePort = async () => {
  const free = http.createServer();
  const port = await listen(free);
  await new Promise((done) => free.close(done));
  return port;
};
/** Starts a program that serves a function at `port`, and hands it the scenario as soon as it listens. */
const served = async (program, args, port, env) => {
  const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (text) => {
      said += text;
    });
  child.on("error", (error) => {
    said += error.message;
  });
  process.on("exit", () => child.kill("SIGKILL"));
  for (const end = Date.now() + 20_000; ; await new Promise((next) => setTimeout(next, 50))) {
    try {
      return await ask(`http://127.0.0.1:${port}/`);
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED" || Date.now() > end || child.exitCode !== null)
        throw new Error(`${error.message}\n${said}`);
    }
  }
};

/**
 * The runtime of Cloudflare itself. The test server of wrangler sends what a Worker asks for through a Node.js in between,
 * which turns a broken connection into an ordinary answer.
 */
const inWorker = async () => {
  const { compatibility_date: date, compatibility_flags: flags } = JSON.parse(
    readFileSync(join(folder, "wrangler.json"), "utf8"),
  );
  const home = mkdtempSync(join(tmpdir(), "tmp-worker-"));
  const port = await freePort();
  // It does not start without the certificates of a system, and a slim image has none. Node.js brings its own.
  writeFileSync(join(home, "certificates.pem"), rootCertificates.join("\n"));
  writeFileSync(join(home, "worker.js"), readFileSync(join(folder, "worker/worker.js")));
  writeFileSync(
    join(home, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "customer", worker = (modules = [(name = "worker.js", esModule = embed "worker.js")], compatibilityDate = "${date}", compatibilityFlags = ${JSON.stringify(flags)}, globalOutbound = "here")),
    (name = "here", network = (allow = ["local"])) ],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "customer")] );
`,
  );
  const { default: workerd } = createRequire(tools.resolve("wrangler/package.json"))("workerd");
  return served(workerd, ["serve", join(home, "config.capnp")], port, {
    SSL_CERT_FILE: join(home, "certificates.pem"),
  });
};

/** Supabase takes our library from npm. Here npm is this machine, with nothing in it but our packed file. */
const inSupabase = async () => {
  const about = JSON.parse(readFileSync(join(folder, "node_modules/@novitora/sdk/package.json"), "utf8"));
  const packed = readFileSync(join(folder, "sdk.tgz"));
  let registry = "";
  const npm = http.createServer((request, response) => {
    if (request.url.endsWith(".tgz")) return response.end(packed);
    if (decodeURIComponent(request.url) !== "/@novitora/sdk") return response.writeHead(404).end();
    const dist = {
      tarball: `${registry}/sdk.tgz`,
      integrity: `sha512-${createHash("sha512").update(packed).digest("base64")}`,
      shasum: createHash("sha1").update(packed).digest("hex"),
    };
    response.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        name: about.name,
        "dist-tags": { latest: about.version },
        versions: { [about.version]: { ...about, dist } },
      }),
    );
  });
  registry = `http://127.0.0.1:${await listen(npm)}`;
  const port = await freePort();
  const home = mkdtempSync(join(tmpdir(), "tmp-supabase-"));
  const service = join(home, "main");
  mkdirSync(service);
  for (const [from, name] of [
    ["edge.ts", "index.ts"],
    ["steps.mjs", "steps.mjs"],
  ])
    writeFileSync(join(service, name), readFileSync(join(folder, from)));
  return served(
    "edge-runtime",
    ["start", "--ip", "127.0.0.1", "--port", String(port), "--main-service", service],
    port,
    { LD_LIBRARY_PATH: undefined, DENO_DIR: join(home, "deno"), NPM_CONFIG_REGISTRY: registry },
  );
};

const inJsdom = async () => {
  await pass();
  const home = mkdtempSync(join(tmpdir(), "tmp-jsdom-"));
  const [question, answer] = [join(home, "scenario.json"), join(home, "answer.json")];
  writeFileSync(question, JSON.stringify({ given, answer }));
  const jest = join(tools.resolve("jest/package.json"), "../bin/jest.js");
  await new Promise((done, stop) =>
    execFile(
      process.execPath,
      [jest, "--config", "jest.config.json", "--runInBand", "--no-cache"],
      { cwd: folder, env: { ...process.env, PLACES_SCENARIO: question } },
      (error, out, err) => (error ? stop(new Error(`Jest ended with ${error.code}: ${out}${err}`)) : done()),
    ),
  );
  return JSON.parse(readFileSync(answer, "utf8"));
};

const BUNDLED = ["esbuild", "webpack", "vite", "rollup", "parcel"];
const inPlace = BUNDLED.includes(place)
  ? inBrowser("chromium")
  : {
      chromium: inBrowser("chromium"),
      firefox: inBrowser("firefox"),
      webkit: inBrowser("webkit"),
      workers: inWorker,
      "workers-nodejs": inWorker,
      supabase: inSupabase,
      jsdom: inJsdom,
    }[place];
if (!inPlace) throw new Error(`nobody knows the place ${place}`);
const { saved = [], ...result } = await inPlace();
if (saved.length) mkdirSync(run.save_to, { recursive: true });
for (const { name, bytes } of saved) writeFileSync(join(run.save_to, basename(name)), Buffer.from(bytes, "base64"));
console.log(
  JSON.stringify({
    ...result,
    saved: saved.map(({ name }) => join(run.save_to, basename(name))),
    ms: Math.round(performance.now() - began),
  }),
);
process.exit(0);
