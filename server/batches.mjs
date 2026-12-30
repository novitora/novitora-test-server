// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Many jobs of one tool, started with one call.
import crypto from "node:crypto";
import { marks, worlds } from "./accounts.mjs";
import { DAY, FINAL, later, limitsOf, mostMade, newId, nextNumber, now, sleep } from "./basics.mjs";
import { cat, tools } from "./catalogue.mjs";
import { clean } from "./check-body.mjs";
import { err, Fail } from "./errors.mjs";
import { alive } from "./files.mjs";
import { checkFields, credits, end, main, notToday, pump, start } from "./jobs.mjs";
import { onlyHttps, tellBatch } from "./webhooks.mjs";

/** What stands beside `jobs`; everything else belongs into its entries. */
const OF_THE_BATCH = ["webhook_url", "reference", "flow"];
/** With these a start says what is wrong with it. The others are about the account, so they name no job. */
const ABOUT_ONE_JOB = [409, 422];
/** Codes that say something about a file. In a batch they end only the job of that file. */
const ABOUT_A_FILE = new Set([
  "cannot_make_result",
  "content_refused",
  "file_access_denied",
  "file_damaged",
  "file_empty",
  "file_is_web_page",
  "file_not_found",
  "file_too_large",
  "file_unreachable",
  "input_job_failed",
  "no_input_files",
  "too_many_files",
  "unsupported_conversion",
  "unsupported_file",
]);

/** So many files all jobs of a batch may read together. */
const MOST_FILES = 10_000;

/** Where a job stands in the call, and whom an error about it names. Beside `files` the options stand once, for all. */
const inFiles = (at) => ({
  place: `files[${at}]`,
  paramOf: (param) => (param === null || param === "file" ? `files[${at}]` : param),
});
const inJobs = (at) => ({
  place: `jobs[${at}]`,
  paramOf: (param) => (param === null ? `jobs[${at}]` : `jobs[${at}].${param}`),
});
/** Runs what reads one job. What is wrong with it refuses the whole batch, and says which job it is. */
const readAt = ({ place, paramOf }, read) => {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof Fail)) throw error;
    const { code, message, param } = error.body;
    const says = message.startsWith(`"${place}`) ? message : `${place}: ${message}`;
    throw new Fail(code, says, paramOf(param), error.headers);
  }
};

/** What belongs to a single job, with what each entry of `jobs` has then. */
const onlyInJobs = ({ body, batch, needs_one_of: oneOf }) => [
  ...("files" in batch.properties ? [] : [["files", "files"]]),
  ...(oneOf.includes("file") ? oneOf : [])
    .filter((name) => !["file", "files"].includes(name))
    .map((name) => [name, `a ${name}`]),
  ...["deliver_to", "deliver_headers"]
    .filter((name) => name in body.properties)
    .map((name) => [name, "a link", ", because one link takes one file"]),
];

const isEmpty = (entry) => entry === null || (typeof entry === "string" && entry.trim() === "");

/** The entries of a batch, each as if it had been sent alone. Refuses the whole of it when any of them is wrong. */
export function readBatch(tool, body, isTest) {
  const t = tools[tool];
  const { properties } = t.batch;
  const isGiven = (name) => Object.hasOwn(body ?? {}, name) && !isEmpty(body[name]);
  const ofOneJob = onlyInJobs(t).find(([name]) => isGiven(name));
  if (ofOneJob) {
    const [name, has, why = ""] = ofOneJob;
    throw new Fail(
      "unknown_option",
      `A batch of ${tool} has no option "${name}"${why}. Send "jobs", where each entry has ${has} of its own.`,
      name,
    );
  }
  for (const name of ["files", "jobs"]) {
    const at = Array.isArray(body?.[name]) ? body[name].findIndex(isEmpty) : -1;
    if (at >= 0)
      throw new Fail(
        "invalid_option",
        `"${name}[${at}]" is empty. Take it out, or send what belongs there.`,
        `${name}[${at}]`,
      );
  }
  const given = clean({ properties }, body, `A batch of ${tool}`, { takes: new Set(["files"]) });
  const { files, jobs, ...rest } = given;
  const about = Object.fromEntries(Object.entries(rest).filter(([name]) => OF_THE_BATCH.includes(name)));
  if (jobs) {
    if (files)
      throw new Fail("invalid_option", '"jobs" does not go together with "files". Send one of the two.', "jobs");
    const beside = Object.keys(rest).find((name) => !OF_THE_BATCH.includes(name));
    if (beside)
      throw new Fail("invalid_option", `"${beside}" belongs in the entries of "jobs", not beside them.`, beside);
    let read = 0;
    const entries = jobs.map((entry, at) =>
      readAt(inJobs(at), () => {
        const one = clean(t.body, entry, tool, { takes: t.takes });
        read += [...t.takes].flatMap((name) => one[name] ?? []).length;
        if (read > MOST_FILES)
          throw new Fail(
            "limit_reached",
            "All jobs of a batch together can read 10,000 files at most. Put the others into a second batch.",
          );
        checkFields(tool, one, isTest);
        return one;
      }),
    );
    return { about, entries, placeOf: inJobs };
  }
  if (!files)
    throw new Fail(
      "missing_option",
      "files" in properties
        ? `A batch of ${tool} needs "files", or "jobs" when their options differ.`
        : `A batch of ${tool} needs "jobs".`,
      "files" in properties ? "files" : "jobs",
    );
  const own = Object.fromEntries(Object.entries(rest).filter(([name]) => !OF_THE_BATCH.includes(name)));
  const first = clean(t.body, { ...own, file: files[0] }, tool, { takes: t.takes });
  checkFields(tool, first, isTest);
  return { about, entries: files.map((file) => ({ ...first, file })), placeOf: inFiles };
}

export function startBatch(c, tool, { about, entries, placeOf }) {
  const a = c.a;
  onlyHttps(about.webhook_url, "webhook_url");
  const open = [...a.batches.values()].flatMap((b) => b.jobs).filter((j) => !FINAL.has(j.status)).length;
  if (open + entries.length > limitsOf(a).queued_batch_jobs)
    throw new Fail(
      "queue_full",
      "Too many jobs of batches are waiting already. Try again when some have ended.",
      null,
      {
        "Retry-After": "60",
      },
    );
  const price = tools[tool].price.credits * entries.length;
  if (!a.test && a.credits - a.held < price)
    throw new Fail(
      "insufficient_credits",
      `This batch needs ${credits(price)} and you have ${Math.max(0, a.credits - a.held)}. Add credits on the website, then send it again.`,
    );
  const batch = {
    n: nextNumber(),
    id: newId("batch"),
    ...marks(c),
    c,
    tool,
    counts: true, // what tells a batch from a job
    status: "queued",
    jobs: [],
    credits: 0,
    reference: about.reference ?? null,
    flow: about.flow ?? null,
    ttl: entries[0].expires_in || DAY,
    zip: crypto.randomBytes(16).toString("hex"),
    hooks: about.webhook_url ? [about.webhook_url] : [],
    created: now(),
    started: null,
    finished: null,
    expires: null,
    waiters: [],
  };
  const ofBatch = Object.fromEntries(["flow", "reference"].filter((k) => batch[k]).map((k) => [k, batch[k]]));
  const failed = new Map();
  try {
    entries.forEach((entry, index) => {
      const part = { batch, index };
      try {
        batch.jobs.push(start(c, tool, { ...ofBatch, ...entry }, part));
      } catch (error) {
        if (!(error instanceof Fail)) throw error;
        if (!ABOUT_A_FILE.has(error.body.code)) {
          if (!ABOUT_ONE_JOB.includes(error.status) && error.body.code !== "max_credits_reached") throw error;
          readAt(placeOf(index), () => {
            throw error;
          });
        }
        const why = err(error.body.code, error.message, error.body.param);
        const j = start(c, tool, { ...ofBatch, ...entry }, { ...part, failed: why });
        batch.jobs.push(j);
        failed.set(j, why);
      }
    });
  } catch (error) {
    // What was refused has started nothing, so it takes nothing from the day either and leaves no file behind.
    for (const j of batch.jobs) {
      j.gone = true;
      end(j, "canceled", null, true);
      notToday(a, j.load);
      for (const f of j.files) if (f.with === j.id) a.files.delete(f.id);
    }
    throw error;
  }
  // These end before the queue knows of them: in it they would begin, with no file to read.
  for (const [j, why] of failed) end(j, "failed", why);
  for (const j of batch.jobs) a.jobs.set(j.id, j);
  a.batches.set(batch.id, batch);
  look(batch);
  pump(a);
  return batch;
}

/** Called whenever one of its jobs has changed. */
export function look(batch) {
  if (batch.finished || !batch.c.a.batches.has(batch.id)) return;
  if (batch.status === "queued" && batch.jobs.some((j) => j.status !== "queued")) {
    batch.status = "running";
    batch.started = batch.jobs.map((j) => j.started).filter(Boolean)[0] ?? null;
  }
  batch.started ??= batch.jobs.map((j) => j.started).filter(Boolean)[0] ?? null;
  if (batch.jobs.every((j) => FINAL.has(j.status))) over(batch, "finished");
}

function over(batch, status) {
  batch.status = status;
  batch.finished = now();
  batch.doneAt = Date.now();
  batch.expires = later(batch.ttl);
  // The results of all jobs stay until the batch has ended, and as long again as they would alone.
  for (const j of batch.jobs) {
    j.expires = batch.expires;
    for (const f of [...j.outputs, ...j.files.filter((file) => file.with === j.id)]) f.expires = batch.expires;
  }
  for (const wake of batch.waiters.splice(0)) wake();
  tellBatch(batch);
}

export function cancelBatch(batch) {
  if (batch.finished) return;
  batch.status = "canceled"; // so that the end of its last job does not finish it
  batch.finished = now();
  for (const j of [...batch.jobs].reverse()) end(j, "canceled");
  over(batch, "canceled");
}

export const results = (batch) => {
  const all = batch.jobs.flatMap((j) => (j.gone ? [null] : main(j).map((file) => ({ file, job: j }))));
  const most = batch.c.a.test ? { files: 100, bytes: 100 * 1048576 } : mostMade(batch.c.a);
  const isWhole = all.length > 0 && all.every((one) => one && alive(one.file));
  if (batch.status !== "finished" || !isWhole || all.length > most.files) return null;
  if (all.reduce((sum, { file }) => sum + file.size, 0) > most.bytes) return null;
  const times = new Map();
  const nameFor = ({ file, job }) => {
    const several = main(job).length > 1;
    return several ? { folder: job.stem, name: file.name } : { folder: null, name: file.name };
  };
  for (const one of all) {
    const { folder, name } = nameFor(one);
    const key = (folder ?? name).toLowerCase();
    times.set(key, (times.get(key) ?? new Set()).add(one.job));
  }
  return all.map((one) => {
    const { folder, name } = nameFor(one);
    const first = folder ?? name;
    const mark = times.get(first.toLowerCase()).size > 1 ? `${one.job.batch_index}-` : "";
    return { ...one.file, name: folder === null ? `${mark}${name}` : `${mark}${folder}/${name}` };
  });
};

export const zipName = (batch) => `${batch.tool}-${batch.jobs.length}.zip`;
export const zipLink = (batch, base, c) =>
  c?.links !== false && batch.c.links !== false && results(batch)
    ? `${base()}/_zip/${batch.zip}/${encodeURIComponent(zipName(batch))}`
    : null;

export const findZip = (token) => worlds.flatMap((w) => [...w.batches.values()]).find((batch) => batch.zip === token);

export const waitForBatch = (batch, seconds) =>
  batch.finished || !seconds
    ? null
    : Promise.race([new Promise((resolve) => batch.waiters.push(resolve)), sleep(seconds * 1000)]);

/** How long until it is worth asking again. */
export const pauseOf = (batch) => String(Math.min(60, Math.max(3, Math.round(batch.jobs.length / 10))));

export const typeOf = (file) => cat.mime[file.format] || "application/octet-stream";
