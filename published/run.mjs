// Installs the newest published packages and uses them like a customer, one after the other, in one place.
// Each try is stranger/try.mjs, the same program that tries a version before everybody gets it.
//
//   NOVITORA_API_KEY=<a test key> node published/run.mjs <place from places.json> <file for the results>
//     [--again-after <seconds>]            a package that failed is tried a second time, and only then counts as failed
//     [--broken <package>=<folder>]        the trial of the alarm: the packed files in it instead of the published version
//
// Ends with 1 when a package failed, so that the first failure can start the other systems.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { plainCall } from "./plain-call.mjs";

const TRY = process.env.TRY_PROGRAM ?? fileURLToPath(new URL("../stranger/try.mjs", import.meta.url));
const WORKER = fileURLToPath(new URL("worker.mjs", import.meta.url));
const LONGEST = 10 * 60_000; // for one try: a customer would have given up long before

const json = async (address) => {
  const answer = await fetch(address, { signal: AbortSignal.timeout(30_000) });
  if (!answer.ok) throw new Error(`${new URL(address).host} answered ${answer.status}`);
  return answer.json();
};
/** Where each package comes from, and which version a customer gets there today. */
const PACKAGES = {
  node: { from: "npm", newest: async () => (await json("https://registry.npmjs.org/@novitora%2fsdk/latest")).version },
  cli: { from: "npm", newest: async () => (await json("https://registry.npmjs.org/novitora/latest")).version },
  python: { from: "pypi", newest: async () => (await json("https://pypi.org/pypi/novitora/json")).info.version },
  action: {
    from: "github",
    // The page and not GitHub's API, which counts the calls of a whole address.
    newest: async () => {
      const page = "https://github.com/novitora/novitora-convert-action/releases/latest";
      const answer = await fetch(page, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
      const version = /\/tag\/v(\d+\.\d+\.\d+)$/.exec(answer.headers.get("location") ?? "")?.[1];
      if (!version) throw new Error("github.com names no newest release");
      return version;
    },
  },
};

const noFault = (reason, error) => ({ outcome: "no_fault", step: null, reason, error, seconds: null });

/** Runs one try and reads what it wrote. A try that wrote nothing says nothing about the package. */
async function tryOnce({ name, version, packed, runtime }) {
  const folder = await mkdtemp(join(tmpdir(), "published-"));
  const file = join(folder, "try.json");
  const args = [
    runtime === "wrangler" ? WORKER : TRY,
    name,
    version,
    "--from",
    packed ? "folder" : PACKAGES[name].from,
    "--json",
    file,
  ];
  if (packed) args.push("--folder", resolve(packed));
  if (runtime) args.push("--runtime", runtime);
  try {
    const program = spawn(process.execPath, args, { stdio: ["ignore", "inherit", "inherit"] });
    let late = false;
    const timer = setTimeout(() => (late = program.kill("SIGKILL")), LONGEST);
    await new Promise((done) => program.once("error", done).once("close", done));
    clearTimeout(timer);
    if (late) return { outcome: "failed", step: "whole_job", error: "not finished after 10 minutes", seconds: null };
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return noFault("setup", "the try itself could not run");
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function runPlace(place, { key, api, broken = {}, againAfter = null, attempt = tryOnce, newest } = {}) {
  const find = newest ?? ((name) => PACKAGES[name].newest());
  const tries = [];
  const add = (name, version, result) => tries.push({ ...result, package: name, version });
  const apiAtFault = await plainCall({ key, api });
  for (const name of place.packages) {
    if (apiAtFault) {
      add(name, null, noFault(apiAtFault.reason, apiAtFault.error));
      continue;
    }
    let version;
    try {
      version = await find(name);
    } catch (error) {
      add(name, null, noFault("setup", `no newest version: ${error.cause?.code ?? error.message}`));
      continue;
    }
    const once = () =>
      attempt({ name, version, packed: broken[name], runtime: name === "node" ? place.runtime : undefined });
    let result = await once();
    if (result.outcome === "failed" && againAfter !== null) {
      await wait(againAfter * 1000);
      result = await once();
    }
    if (result.outcome === "failed") {
      // The API can have stopped since the first plain call.
      const now = await plainCall({ key, api });
      if (now) result = noFault(now.reason, now.error);
    }
    add(name, version, result);
  }
  return tries;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "again-after": { type: "string" }, broken: { type: "string", multiple: true, default: [] } },
  });
  const places = JSON.parse(await readFile(new URL("places.json", import.meta.url), "utf8"));
  const place = places.find(({ place: name }) => name === positionals[0]);
  if (!place || !positionals[1]) throw new Error("usage: node published/run.mjs <place> <file> [options]");
  if (!process.env.NOVITORA_API_KEY) throw new Error("NOVITORA_API_KEY is not set");
  const tries = await runPlace(place, {
    key: process.env.NOVITORA_API_KEY,
    againAfter: values["again-after"] === undefined ? null : Number(values["again-after"]),
    broken: Object.fromEntries(values.broken.map((pair) => pair.split(/=(.*)/s, 2))),
  });
  // Everybody can fetch this file from the run, so it holds no text of an error.
  await writeFile(
    positionals[1],
    JSON.stringify(tries, [
      "package",
      "version",
      "runtime",
      "outcome",
      "step",
      "reason",
      "seconds",
      "install",
      "first_call",
      "whole_job",
    ]),
  );
  for (const { package: name, version, outcome, step, reason, error } of tries)
    console.log(`${place.place}: ${name} ${version ?? ""} ${outcome} ${step ?? reason ?? ""} ${error ?? ""}`.trimEnd());
  process.exitCode = tries.some(({ outcome }) => outcome === "failed") ? 1 : 0;
}
