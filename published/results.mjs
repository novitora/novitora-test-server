// Puts the results of one run into the file that our watcher and the public page read. This program installs
// nothing and runs in a job that may write to the repository, so it believes nothing it reads: the files come from
// jobs in which packages of others ran.
//
//   node published/results.mjs <folder with <place>/tries.json> <results.json, read and written>
//     --places linux,windows --id <number of the run> --started <time> [--trial]
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const KEPT = 80; // runs: a little more than three days
const STEPS = new Set([
  "install",
  "first_call",
  "whole_job",
  "lost_answer",
  "cut_download",
  "webhook",
  "compare",
  "signed",
]);
const REASONS = new Set(["api", "limit", "setup", "no_machine"]);

const pick = (value, allowed) => (allowed.has(value) ? value : null);
const match = (value, shape) => (typeof value === "string" && shape.test(value) ? value : null);
const seconds = (value) =>
  Object.fromEntries(
    ["install", "first_call", "whole_job"].map((part) => {
      const number = value?.[part];
      return [part, Number.isFinite(number) && number >= 0 && number < 3600 ? Math.round(number * 10) / 10 : null];
    }),
  );

/**
 * One try as we publish it. What does not look right becomes "no fault": an odd file must ring no phone. The words of an
 * error stay in the log of the run, where GitHub hides the key.
 */
export function clean(given, { place, system }, name) {
  const found = Array.isArray(given) ? given.find((one) => one?.package === name) : undefined;
  const base = { place, package: name, system, runtime: null, version: null, step: null, reason: null };
  if (!found) return { ...base, outcome: "no_fault", reason: "no_machine", seconds: seconds() };
  const outcome = pick(found.outcome, new Set(["ok", "failed", "no_fault"])) ?? "no_fault";
  return {
    ...base,
    // Of "deno 2.9.8 (stable, …)" the name and the number.
    runtime: /^(node|python|bun|deno|wrangler) \d{1,3}(\.\d{1,3}){1,2}/.exec(String(found.runtime))?.[0] ?? null,
    version: match(found.version, /^\d+\.\d+\.\d+$/),
    outcome,
    step: outcome === "failed" ? (pick(found.step, STEPS) ?? "whole_job") : null,
    reason: outcome === "no_fault" ? (pick(found.reason, REASONS) ?? "setup") : null,
    seconds: seconds(found.seconds),
  };
}

/** Since when a package works in a place. Only the newest runs are kept, so each run hands the time on to the next. */
function goodSince(one, before, started, trial) {
  const known = before?.good_since ?? null;
  if (trial || one.outcome === "no_fault") return known; // says nothing about the package
  return one.outcome === "ok" ? (known ?? started) : null;
}

export function addRun(before, { id, started, places, read, trial = false }) {
  const earlier = Array.isArray(before?.runs) ? before.runs.filter((run) => run.id !== id) : [];
  const last = (place, name) =>
    earlier
      .filter((run) => !run.trial)
      .flatMap((run) => run.tries)
      .find((one) => one.place === place && one.package === name);
  const tries = places.flatMap((place) =>
    place.packages.map((name) => {
      const one = clean(read(place.place), place, name);
      return { ...one, good_since: goodSince(one, last(place.place, name), started, trial) };
    }),
  );
  const runs = [{ id, started_at: started, trial, tries }, ...earlier].slice(0, KEPT);
  return { format: 1, written_at: new Date().toISOString(), runs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      places: { type: "string" },
      id: { type: "string" },
      started: { type: "string" },
      trial: { type: "boolean", default: false },
    },
  });
  const [folder, file] = positionals;
  const id = Number(values.id);
  if (!folder || !file || !values.places || !Number.isSafeInteger(id) || Number.isNaN(Date.parse(values.started ?? "")))
    throw new Error(
      "usage: node published/results.mjs <folder> <file> --places <names> --id <number> --started <time>",
    );
  const all = JSON.parse(await readFile(new URL("places.json", import.meta.url), "utf8"));
  const names = values.places.split(",");
  const places = all.filter(({ place }) => names.includes(place));
  if (places.length !== names.length) throw new Error(`places.json does not know all of: ${values.places}`);
  // actions/download-artifact creates a subfolder per artifact only when more than one is downloaded;
  // with a single artifact (the usual hourly run with linux alone), <place>.json lands directly in folder.
  const given = new Map();
  for (const { place } of places) {
    let parsed = null;
    for (const candidate of [
      join(folder, place, `${place}.json`),
      join(folder, `${place}.json`),
      join(folder, place, "tries.json"),
    ]) {
      parsed = await readFile(candidate, "utf8")
        .then(JSON.parse)
        .catch(() => null);
      if (parsed !== null) break;
    }
    given.set(place, parsed);
  }
  // No file is the first run. One that cannot be read is an error, or the earlier runs would be lost.
  const before = existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : null;
  const after = addRun(before, {
    id,
    started: new Date(values.started).toISOString(),
    places,
    trial: values.trial,
    read: (place) => given.get(place),
  });
  await writeFile(file, `${JSON.stringify(after)}\n`);
  console.log(`${after.runs[0].tries.length} tries written, ${after.runs.length} runs kept`);
}
