// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Many jobs of one tool, started with one call.
import crypto from "node:crypto";
import { marks, worlds } from "./accounts.mjs";
import { DAY, FINAL, later, limitsOf, mostMade, newId, nextNumber, now, sleep } from "./basics.mjs";
import { cat, tools } from "./catalogue.mjs";
import { clean } from "./check-body.mjs";
import { err, Fail } from "./errors.mjs";
import { alive, cut } from "./files.mjs";
import { credits, end, main, pump, start } from "./jobs.mjs";
import { onlyHttps, tellBatch } from "./webhooks.mjs";

/** What stands beside `jobs`; everything else belongs into its entries. */
const OF_THE_BATCH = ["webhook_url", "reference", "flow"];
/** Beside `files` this is about the batch, not about each of its jobs. */
const NOT_FOR_EACH = ["webhook_url", "reference"];
const MOST = 1000;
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

/** The entries of a batch, each as if it had been sent alone. Refuses the whole of it when any of them is wrong. */
export function readBatch(tool, body) {
  const t = tools[tool];
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Fail("invalid_request", "Send a JSON object.");
  const given = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null && value !== ""));
  const { files, jobs, ...rest } = given;
  if (files === undefined && jobs === undefined)
    throw new Fail("missing_option", 'A batch needs "files" or "jobs".', t.takes.has("file") ? "files" : "jobs");
  if (files !== undefined && jobs !== undefined)
    throw new Fail("invalid_option", '"files" does not go together with "jobs". Send one of them.', "jobs");
  const name = files === undefined ? "jobs" : "files";
  const list = given[name];
  if (name === "files" && !(t.takes.has("file") && t.takes.size === 1) && tool !== "convert")
    throw new Fail("unknown_option", `${tool} has no single file, so a batch of it takes "jobs".`, "files");
  if (!Array.isArray(list)) throw new Fail("invalid_option", `"${name}" must be a list.`, name);
  if (!list.length) throw new Fail("invalid_option", `"${name}" needs at least 1.`, name);
  if (list.length > MOST) throw new Fail("invalid_option", `"${name}" takes at most ${MOST}.`, name);
  const pick = (from) => Object.fromEntries(OF_THE_BATCH.filter((key) => key in from).map((key) => [key, from[key]]));
  const about = clean({ properties: pick(t.body.properties) }, pick(rest), tool);

  const check = (entry, place) => {
    try {
      return clean(t.body, entry, tool, { takes: t.takes, some: t.needs_one_of });
    } catch (error) {
      if (error instanceof Fail && place) error.body.param = [place, error.body.param].filter(Boolean).join(".");
      throw error;
    }
  };
  if (name === "jobs") {
    for (const key of Object.keys(rest))
      if (!OF_THE_BATCH.includes(key))
        throw new Fail("invalid_option", `"${key}" belongs into the entries of "jobs".`, key);
    return { about, entries: list.map((entry, at) => check(entry, `jobs[${at}]`)) };
  }
  if (rest.deliver_to || rest.deliver_headers)
    throw new Fail(
      "invalid_option",
      'One link takes one file, so "deliver_to" stands in the entries of "jobs".',
      rest.deliver_to ? "deliver_to" : "deliver_headers",
    );
  const own = Object.fromEntries(Object.entries(rest).filter(([key]) => !NOT_FOR_EACH.includes(key)));
  const entries = list.map((file, at) => {
    if (typeof file !== "string") throw new Fail("invalid_option", `"files[${at}]" must be text.`, `files[${at}]`);
    return check({ ...own, file });
  });
  return { about, entries };
}

export function startBatch(c, tool, { about, entries }) {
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
      `This batch needs ${credits(price)} and you have ${Math.max(0, a.credits - a.held)}.`,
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
  try {
    entries.forEach((entry, index) => {
      const part = { batch, index };
      try {
        start(c, tool, { ...ofBatch, ...entry }, part);
      } catch (error) {
        if (!(error instanceof Fail) || !ABOUT_A_FILE.has(error.body.code)) throw error;
        start(
          c,
          tool,
          { ...ofBatch, ...entry },
          { ...part, failed: err(error.body.code, error.message, error.body.param) },
        );
      }
    });
  } catch (error) {
    for (const j of batch.jobs) {
      j.gone = true;
      end(j, "canceled");
      a.jobs.delete(j.id);
    }
    throw error;
  }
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

export const zipLink = (batch, base, c) =>
  c?.links !== false && batch.c.links !== false && results(batch)
    ? `${base()}/_zip/${batch.zip}/${encodeURIComponent(cut(batch.tool, 100))}.zip`
    : null;

export const findZip = (token) => worlds.flatMap((w) => [...w.batches.values()]).find((batch) => batch.zip === token);

export const waitForBatch = (batch, seconds) =>
  batch.finished || !seconds
    ? null
    : Promise.race([new Promise((resolve) => batch.waiters.push(resolve)), sleep(seconds * 1000)]);

/** How long until it is worth asking again. */
export const pauseOf = (batch) => String(Math.min(60, Math.max(3, Math.round(batch.jobs.length / 10))));

export const typeOf = (file) => cat.mime[file.format] || "application/octet-stream";
