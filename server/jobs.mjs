// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import crypto from "node:crypto";
import {
  count,
  group,
  isGuest,
  marks,
  minutesLeft,
  slowFrom,
  stopFrom,
  teamStops,
  today,
  unpaid,
} from "./accounts.mjs";
import {
  base,
  DAY,
  FINAL,
  JOB_FIELDS,
  JOIN,
  KIND,
  LEAST_UNPAID,
  later,
  limitsOf,
  MB,
  mostMade,
  newId,
  nextNumber,
  now,
  SHARE,
  SPEED,
  sha,
  sleep,
  TEST_BYTES,
  TEST_JOBS,
  TEST_PICTURES,
  TEST_SECONDS,
} from "./basics.mjs";
import { look } from "./batches.mjs";
import { cat, tools } from "./catalogue.mjs";
import { needsOneOf } from "./check-body.mjs";
import { err, Fail, STATUS_OF } from "./errors.mjs";
import { acts, addFile, alive, CAN_BE, cut, ext, link, PLAIN, plainName, showFile, takeFile } from "./files.mjs";
import { planFor, refuseOnPurpose } from "./on-purpose.mjs";
import { checkOptions, wrongValue } from "./option-rules.mjs";
import { exampleOf } from "./results.mjs";
import { deliver, goodStorage, newDelivery } from "./storage.mjs";
import { ways } from "./ways.mjs";
import { onlyHttps, tell } from "./webhooks.mjs";

export const bare = (u) => u.split(/[?#]/)[0];
export const main = (j) => j.outputs.filter((f) => !f.label);
/**
 * Every file of a job, with the field of its own that it came in, such as "subtitles", or null when the job works on it,
 * and with its place in the request: `file`, `files[2]` or `subtitles`.
 * A file that was there before does not know that itself, and one file can come in two fields.
 */
const filesOf = (j) =>
  j.sources.flatMap((x, i) => {
    const name = j.fields[i];
    const field = ["file", "files"].includes(name) ? null : name;
    const place = name === "files" ? `files[${i - j.fields.indexOf(name)}]` : name;
    // A job whose result is still on its way to a storage has not ended, and gives none yet.
    return (!x.tool ? [x] : FINAL.has(x.status) ? main(x) : []).map((file) => ({ file, field, place }));
  });
/** The files that it reads, or is going to read once it begins. */
const inputsOf = (j) => (j.started || FINAL.has(j.status) ? j.files : filesOf(j).map(({ file }) => file));
const labelled = (j, shown) => {
  const inputs = new Set(inputsOf(j));
  const fields = filesOf(j).filter(({ file }) => inputs.has(file));
  return shown.map((file, i) => ({ ...file, label: fields[i]?.field ?? null }));
};
/** What an error about one file names: its place among several, or the field beside the main one. */
const placeIn = (j, f) => filesOf(j).find(({ file }) => file === f)?.place ?? "file";
export const depth = (j) => (FINAL.has(j.status) ? 0 : 1 + Math.max(0, ...j.sources.filter((x) => x.tool).map(depth)));
export const rootOf = (j) => {
  const up = j.sources.find((x) => x.tool && ["failed", "canceled"].includes(x.status));
  return j.error?.code === "input_job_failed" && up ? rootOf(up) : j;
}; // the first job that went wrong
export const few = (l, c) => {
  const o = [];
  let n = 0;
  for (const f of l.slice(0, 100)) {
    const x = showFile(f, c);
    n += JSON.stringify(x).length;
    if (n > 45000) break;
    o.push(x);
  }
  return o;
}; // the job stays under 100 KB
/** With the id of the request that started it: that is the one to quote. */
export const showError = (j) => j.error && { ...j.error, request_id: j.requestId ?? j.batch?.requestId ?? null };
/** What a job made. While its result is on the way to a storage of yours, the job has not ended and shows none yet. */
export const madeBy = (j) => (j.status === "delivering" ? [] : j.outputs);
export const showJob = (j, c) => ({
  id: j.id,
  tool: j.tool,
  status: j.status,
  progress:
    j.status === "succeeded"
      ? 100
      : j.status === "running"
        ? Math.min(99, Math.floor(((Date.now() - j.t0) / j.ms) * 100))
        : null,
  options: j.options,
  inputs: labelled(j, few(inputsOf(j), c)),
  input_count: inputsOf(j).length,
  input_jobs: j.sources.filter((x) => x.tool).map((x) => x.id),
  outputs: few(madeBy(j), c),
  output_count: madeBy(j).length,
  download_url: !madeBy(j).length
    ? null
    : main(j).length === 1
      ? link(main(j)[0], c)
      : main(j).length && c?.links !== false && main(j).every((f) => alive(f) && f.links)
        ? `${base}/_zip/${j.zip}/${encodeURIComponent(cut(j.stem, 100))}.zip`
        : null,
  data: j.expires && Date.parse(j.expires) < Date.now() ? null : j.data,
  error: showError(j),
  warnings: j.warnings,
  credits: j.credits,
  run_seconds: j.ran,
  reference: j.reference,
  flow: j.flow,
  test: j.c.a.test,
  batch_id: j.batch?.id ?? null,
  batch_index: j.batch ? j.batch_index : null,
  delivery: j.delivery,
  created_at: j.created,
  started_at: j.started,
  finished_at: j.finished,
  expires_at: j.expires,
});
export const midnight = () => ({ "Retry-After": String(Math.ceil((DAY * 1000 - (Date.now() % (DAY * 1000))) / 1000)) });
export const credits = (n) => `${n} credit${n === 1 ? "" : "s"}`;
export const shareOf = (a, load) => limitsOf(a)[`running_${KIND[load]}_jobs`];
/** A start that was refused does not count for the day of the test keys. */
export const notToday = (a, load) => {
  if (!a.test) return;
  a.ran.jobs--;
  if (load === "ai") a.ran.pictures--;
};
export function hold(c, n, load) {
  // the first price: the account, the caller's own cap and the pass, all or none
  const a = c.a;
  const p = c.pass;
  if (a.test) {
    n = 0;
    if (a.ran.day !== today()) a.ran = { day: today(), jobs: 0, pictures: 0 };
    if (a.ran.jobs >= TEST_JOBS)
      throw new Fail(
        "unpaid_limit_reached",
        `A test key runs ${TEST_JOBS} jobs a day. Go on after midnight UTC, or use a live key.`,
        null,
        midnight(),
      );
    if (load === "ai" && a.ran.pictures >= TEST_PICTURES)
      throw new Fail(
        "unpaid_limit_reached",
        `A test key makes ${TEST_PICTURES} AI pictures a day. Go on after midnight UTC, or use a live key.`,
        null,
        midnight(),
      );
  }
  if (!a.test && minutesLeft(c) <= 0)
    throw new Fail(
      "unpaid_limit_reached",
      `Too much work of today failed or was canceled${isGuest(c) && !teamStops(a) && unpaid(c) < stopFrom(c) ? " in this team's apps and web pages" : ""}. Go on after midnight UTC.`,
      null,
      midnight(),
    );
  if (!a.test && a.credits - a.held < n)
    throw new Fail(
      "insufficient_credits",
      `This job needs ${credits(n)} and you have ${Math.max(0, a.credits - a.held)}. Add credits on the website, then send it again.`,
    );
  const k = p ? c.maker : c;
  if (n && k.cap !== null && k.cap - k.spent - k.held < n)
    throw new Fail(
      "spending_cap_reached",
      `This ${k.type} may use ${credits(k.cap)} a month and has ${Math.max(0, k.cap - k.spent - k.held)} left.`,
    );
  if (p) {
    if (p.max_credits - p.spent - p.held - Math.floor(p.burnt) < n)
      throw new Fail("pass_used_up", "This pass has used the credits it was given. Ask your server for a new one.");
    if (p.done + p.open >= p.max_jobs)
      throw new Fail("pass_used_up", "This pass has started all the jobs it may. Ask your server for a new one.");
    if (p.tries >= p.max_jobs * 5)
      throw new Fail("pass_used_up", "This pass has tried too often. Ask your server for a new one.");
  }
  a.held += n;
  k.held += n;
  if (p) {
    p.held += n;
    p.open++;
    p.tries++;
  }
  if (a.test) {
    a.ran.jobs++;
    if (load === "ai") a.ran.pictures++;
  }
  return n;
}
export function nextMinute(j, n) {
  // null = go on; otherwise why the job stops, free. One rule for all limits: the youngest job under the same limit gives way, so that older ones can end
  const c = j.c;
  const a = c.a;
  const p = c.pass;
  const k = p ? c.maker : c;
  if (a.test || !n) return null;
  if (j.body.max_credits != null && j.held + n > j.body.max_credits)
    return err(
      "max_credits_reached",
      `The job would cost more than ${credits(j.body.max_credits)}, so we stopped it.`,
      "max_credits",
    );
  for (const [short, under, code, why] of [
    [
      () => p && p.spent + p.held + Math.floor(p.burnt) + n > p.max_credits,
      (x) => x.c.pass === p,
      "pass_used_up",
      "The pass has no credits left",
    ],
    [
      () => k.cap !== null && k.spent + k.held + n > k.cap,
      (x) => (x.c.maker || x.c) === k,
      "spending_cap_reached",
      `This ${k.type} has reached its monthly limit`,
    ],
    [() => a.credits - a.held < n, () => true, "insufficient_credits", "The credits ran out"],
  ])
    while (short()) {
      const last = [...a.jobs.values()]
        .filter((x) => !FINAL.has(x.status) && x.held && under(x))
        .sort((x, y) => y.n - x.n)[0];
      const e = err(code, `${why}, and this was the youngest job, so we stopped it. It costs nothing.`);
      if (!last || last === j) return e;
      end(last, "failed", e, true);
    }
  a.held += n;
  k.held += n;
  if (p) p.held += n;
  j.held += n;
  return null;
}
export function release(j) {
  const k = j.c.pass ? j.c.maker : j.c;
  j.c.a.held -= j.held;
  k.held -= j.held;
  if (j.c.pass) {
    j.c.pass.held -= j.held;
    j.c.pass.open--;
  }
  j.held = 0;
}

/** Why `convert` could do this with no file at all: said before anybody looks at the file. */
const goodTarget = (to, set) => {
  const ways = Object.values(cat.pairs).flatMap((from) => (from[to] ? [from[to]] : []));
  const asked = Object.keys(set).filter((o) => !["to", "from_format", "file_name"].includes(o) && set[o] !== false);
  for (const o of asked)
    if (!ways.some((way) => way.includes(o)))
      throw new Fail(
        "option_not_supported",
        `"${o}" does nothing for ${to}. ${to === "pdf" && ELSE[o] ? `For a PDF, use ${ELSE[o]}.` : "Leave it out."}`,
        o,
      );
  const able = Object.entries(cat.pairs).filter(([, from]) => from[to] && asked.every((o) => from[to].includes(o)));
  const wrong = able.map(([from]) => wrongValue(set, from, to));
  if (wrong.length && wrong.every(Boolean)) throw new Fail("option_not_supported", wrong[0].says, wrong[0].param);
};
const setIn = (t, b) =>
  Object.fromEntries(
    Object.entries(b).filter(
      ([n, v]) => !t.takes.has(n) && !JOB_FIELDS.includes(n) && v !== t.body.properties[n].default,
    ),
  );
/** What can be wrong with the fields of a start whatever its files are. */
export const checkFields = (tool, b, isTest) => {
  const t = tools[tool];
  const set = setIn(t, b);
  const { file, files } = b;
  if (tool === "convert" && files?.length > 1 && !JOIN.to.includes(b.to))
    throw new Fail(
      "unsupported_conversion",
      `Several pictures become one ${JOIN.to.join(" or one ")}. For ${b.to} start one job for each file.`,
      "to",
    );
  if (tool === "convert") goodTarget(b.to, set);
  checkOptions(tool, { ...set, ...(file && { file }), ...(files && { files }) }, isTest);
  needsOneOf(t.body, b, tool, t.needs_one_of);
};

/**
 * `part`: its place in a batch, and why it fails at once when something is wrong with its file. Such a job is only
 * made here: the batch lets it begin or fail once nothing refuses the whole of it.
 */
export function start(c, tool, b, part = null) {
  const a = c.a;
  const t = tools[tool];
  const P = t.body.properties;
  const set = setIn(t, b);
  checkFields(tool, b, a.test);
  onlyHttps(b.webhook_url, "webhook_url");
  if (c.pass)
    for (const o of ["deliver_to", "deliver_headers"])
      if (o in b) throw new Fail("missing_scope", `A web page cannot set "${o}". Your server does.`, o);
  if (b.deliver_to) goodStorage(b.deliver_to, b.deliver_headers ?? {});
  if (b.deliver_headers && !b.deliver_to)
    throw new Fail(
      "missing_option",
      '"deliver_headers" needs "deliver_to", the link that was signed with them.',
      "deliver_to",
    );
  if (b.max_credits && b.max_credits < t.price.credits)
    throw new Fail(
      "max_credits_reached",
      `This job starts at ${credits(t.price.credits)}, and "max_credits" is ${b.max_credits}. Raise "max_credits" or leave it out.`,
      "max_credits",
    );
  const line = part ? [] : [...a.jobs.values()].filter((j) => j.status === "queued" && !j.batch);
  const heavy = line.filter((j) => j.load === "heavy");
  const hard = t.load === "heavy";
  const all = limitsOf(a);
  if (
    c.type === "app" &&
    (line.filter((j) => j.app).length >= all.queued_jobs / 2 ||
      (hard && heavy.filter((j) => j.app).length >= all.queued_heavy_jobs / 2))
  )
    throw new Fail("queue_full", "Too many jobs of apps are waiting already. Try again when some have ended.", null, {
      "Retry-After": "30",
    });
  if (
    c.pass &&
    (line.filter((j) => j.c.pass).length >= SHARE.queued_jobs ||
      (hard && heavy.filter((j) => j.c.pass).length >= SHARE.queued_heavy_jobs))
  )
    throw new Fail("queue_full", "Too many visitors of this page are waiting already. Try again in a moment.", null, {
      "Retry-After": "30",
    });
  if (line.length >= all.queued_jobs)
    throw new Fail("queue_full", "1,000 jobs are waiting already. Try again when some have ended.", null, {
      "Retry-After": "30",
    });
  if (hard && heavy.length >= all.queued_heavy_jobs)
    throw new Fail(
      "queue_full",
      "100 heavy jobs (video, reading scans, 3D, web pages) are waiting already. Lighter tools go on.",
      null,
      { "Retry-After": "30" },
    );
  if (!part?.failed) refuseOnPurpose(tool);
  const held = hold(c, t.price.credits, t.load);
  const mine = [];
  const sum = { n: 0 };
  const j = {
    n: nextNumber(),
    id: newId("job"),
    ...marks(c),
    c,
    tool,
    load: t.load,
    status: "queued",
    options: Object.fromEntries(
      Object.entries(set)
        .filter(([n]) => !P[n].writeOnly)
        .map(([n, v]) => [n, tool === "capture-webpage" && n === "url" ? bare(v) : v]),
    ),
    set,
    body: b,
    sources: [],
    fields: [], // the field that each source came in
    files: [],
    outputs: [],
    data: null,
    error: null,
    warnings: [],
    credits: 0,
    ran: null,
    held,
    price: t.price,
    reference: c.pass ? c.pass.reference : (b.reference ?? null),
    flow: b.flow ?? null,
    ttl: b.expires_in || DAY,
    zip: crypto.randomBytes(16).toString("hex"),
    hooks: b.webhook_url ? [b.webhook_url] : [],
    delivery: b.deliver_to ? newDelivery(b.deliver_to) : null,
    planned: null,
    batch: part?.batch ?? null,
    batch_index: part?.index ?? null,
    stem: "result",
    created: now(),
    at: Date.now(),
    started: null,
    finished: null,
    expires: null,
    waiters: [],
  };
  if (part?.failed) return j;
  try {
    for (const n of t.takes)
      if (n in b)
        for (const [at, v] of [].concat(b[n]).entries()) {
          const x = takeFile(c, v, Array.isArray(b[n]) ? `${n}[${at}]` : n, { html: b.from_format === "html", sum });
          if (!x.tool && !String(v).startsWith("file_")) {
            x.with = j.id;
            mine.push(x);
          }
          j.sources.push(x);
          j.fields.push(n);
        }
    if (t.min_files > 1 && j.sources.length < t.min_files && !j.sources.some((x) => x.tool))
      throw new Fail("missing_option", `${tool} needs at least ${t.min_files} files.`, "files");
    j.files = j.sources.filter((x) => !x.tool);
    check(
      j,
      j.files.filter((f) => f.status === "ready"),
      true,
    );
    for (const f of j.files) f.used = true;
  } catch (e) {
    release(j);
    notToday(a, t.load);
    if (c.pass) c.pass.tries--;
    for (const f of mine) a.files.delete(f.id);
    throw e;
  }
  j.planned = planFor(tool);
  if (part) return j;
  a.jobs.set(j.id, j);
  pump(a);
  return j;
}
// What can only be known once the bytes are here. early = still inside the request, so it is an HTTP error; later it is the job that fails.
/** Nothing gets smaller than this, so a test can ask for too little. */
const SMALLEST = 2048;
const MOST_NAMED = 12;
const listed = (list) =>
  list.length > MOST_NAMED
    ? `${list.slice(0, MOST_NAMED).join(", ")} and ${list.length - MOST_NAMED} more`
    : list.join(", ");
/** What helps with a file that a tool does not take, or nothing. */
const wayOn = (tool, from) => {
  const found = Object.entries(cat.waysOn[tool] ?? {}).find(([, formats]) => formats.split(" ").includes(from));
  return found ? ` ${found[0].replace("{format}", from)}` : "";
};
export const ELSE = {
  pages: "split-pdf or delete-pdf-pages",
  password: "unlock-pdf",
  max_bytes: "compress-pdf",
  color: "grayscale-pdf",
};
export function check(j, files, early) {
  const bad = (code, m, p) => {
    throw early && STATUS_OF[code]
      ? new Fail(code, m, p)
      : early
        ? new Fail("option_not_supported", m, p)
        : err(code, m, p);
  };
  const t = tools[j.tool];
  const list = "files" in j.body;
  const where = list ? "files" : "file";
  const whole = files.reduce((n, f) => n + (f.size || 0), 0);
  const atMost = limitsOf(j.c.a).max_file_size;
  const joined = j.tool === "convert" && files.length > 1;
  const into = JOIN.to.join(" or one ");
  if (files.length > 1 && whole > atMost)
    bad("file_too_large", `The files of one job can have ${atMost} bytes together, and these have ${whole}.`, where);
  if (!early && !list && j.sources.filter((x) => x.tool).some((x) => main(x).length > 1))
    bad(
      "too_many_files",
      `${j.tool} takes one file, and that job made ${main(j.sources.find((x) => x.tool)).length}. Use one of its file ids.${
        j.tool === "convert" &&
        JOIN.to.includes(j.body.to) &&
        j.sources
          .filter((x) => x.tool)
          .flatMap(main)
          .every((f) => JOIN.from.includes(f.format))
          ? ` To put them all into one ${j.body.to}, give the job in "files".`
          : ""
      }`,
      "file",
    );
  if (joined && !JOIN.to.includes(j.body.to))
    bad(
      "unsupported_conversion",
      `Several pictures become one ${into}. For ${j.body.to} start one job for each file.`,
      "to",
    );
  for (const { file: f, field: name, place } of filesOf(j)) {
    if (!files.includes(f)) continue;
    if (name) {
      const { accepts } = t.file_fields.find((one) => one.name === name);
      if (f.size === 0) bad("file_empty", "The file has no content.", name);
      if (!f.format)
        bad(
          "unsupported_file",
          `We cannot tell what kind of file ${f.name} is. Send it to POST /v1/files with a name that has its ending.`,
          name,
        );
      if (!accepts.includes(f.format))
        bad("unsupported_file", `"${name}" does not take ${f.format} files. It takes: ${accepts.join(", ")}.`, name);
      continue;
    }
    const named = j.tool === "convert" && j.body.from_format;
    const from = named || f.format;
    const to = j.body.to;
    const most = j.tool !== "convert" ? t.max_file_size : (cat.facts[from]?.[to]?.max_file_size ?? cat.sizes[from]);
    if (
      named &&
      f.format &&
      named !== f.format &&
      ![PLAIN, CAN_BE.pdf].some((l) => l.includes(named) && l.includes(f.format))
    )
      bad(
        "unsupported_file",
        `${f.name} is a ${f.format} file, not the ${named} that "from_format" names. Leave "from_format" out.`,
        "from_format",
      );
    if (!from)
      bad(
        "unsupported_file",
        `We cannot tell what kind of file ${f.name} is. ${j.tool === "convert" ? 'Say it with "from_format".' : "Send it to POST /v1/files with a name that has its ending."}`,
        place,
      );
    if (j.set.password && from !== "pdf")
      bad("option_not_supported", `"password" is for PDFs, and ${f.name} is not one. Leave it out.`, "password");
    if (j.tool !== "convert") {
      if (!t.accepts.includes(from))
        bad(
          "unsupported_file",
          `${j.tool} does not take ${from} files. It takes: ${listed(t.accepts)}.${wayOn(j.tool, from)}`,
          place,
        );
      if (f.size > most)
        bad("file_too_large", `${j.tool} takes files up to ${most} bytes, and ${f.name} has ${f.size}.`, place);
      if (j.tool === "edit-metadata" && from === "pdf")
        for (const o of ["copyright", "taken_at", "latitude"])
          if (o in j.body)
            bad(
              "option_not_supported",
              `A PDF has no place for "${o}". It has a title, an author and a description. Leave it out.`,
              o,
            );
      continue;
    }
    const can = cat.pairs[from];
    if (!can) bad("unsupported_file", `We do not read ${from} files.`, place);
    if (joined && !JOIN.from.includes(from))
      bad(
        "unsupported_file",
        `${f.name} is a ${from} file, and these can become one ${to} together: ${JOIN.from.join(", ")}.${/^image\//.test(cat.mime[from]) ? " With convert you can turn it into one of these first." : to === "pdf" && from === "pdf" ? " To join it with others use merge-pdf." : to === "pdf" && can.pdf ? " To join it with others, turn each file into a PDF with convert, then use merge-pdf." : ""}`,
        place,
      );
    if (from === to && (can.zip || can["7z"]))
      bad("unsupported_conversion", `The file is a ${to} already, and we do not pack it again.`, "to");
    if (f.size > most)
      bad(
        "file_too_large",
        `A ${from} file can be ${most} bytes at most, and ${list ? f.name : "this one"} has ${f.size}.`,
        place,
      );
    if (!can[to] && from !== to)
      bad(
        "unsupported_conversion",
        `We cannot turn ${from} into ${to}. From ${from} you can make: ${listed(Object.keys(can))}.`,
        "to",
      );
    for (const o of Object.keys(j.set))
      if (
        !["to", "from_format", "file_name", "password"].includes(o) &&
        j.set[o] !== false &&
        !(can[to] || []).includes(o)
      )
        bad(
          "option_not_supported",
          from === to
            ? `The file is ${to} already, and convert does not change "${o}" there.${from === "pdf" && ELSE[o] ? ` Use ${ELSE[o]}.` : ""}`
            : `"${o}" does nothing when ${from} becomes ${to}. Leave it out.`,
          o,
        );
    const wrong = wrongValue(j.set, from, to);
    if (wrong) bad("option_not_supported", wrong.says, wrong.param);
  }
}
export function end(j, status, error = null, gaveWay = false) {
  if (FINAL.has(j.status)) return;
  if (j.status === "delivering" && status === "canceled") [status, error] = ["succeeded", null]; // its work is done
  const a = j.c.a;
  const ran = j.t0 ? Math.min(j.sec, ((Date.now() - j.t0) * SPEED) / 1000) : null;
  clearTimeout(j.timer);
  if (j.delivery?.status === "pending") Object.assign(j.delivery, { status: "skipped", finished_at: now() });
  j.status = status;
  j.finished = now();
  j.doneAt = Date.now();
  j.expires = j.batch ? null : later(j.ttl); // a batch says it for all of its jobs, once the last has ended
  j.ran = ran === null ? null : Math.round((status === "succeeded" ? j.sec : ran) * 10) / 10;
  if (status === "succeeded") {
    // it costs what was set aside for it, never more
    if (!a.test) {
      j.credits = j.held;
      a.credits -= j.credits;
      const k = j.c.pass ? j.c.maker : j.c;
      k.spent += j.credits;
      count(j.c, 0, j.credits);
      if (j.c.pass) j.c.pass.spent += j.credits;
    }
    if (j.c.pass) j.c.pass.done++;
  } else {
    j.error = error || err("job_canceled", "The job was canceled.");
    for (const f of j.outputs) j.c.a.files.delete(f.id);
    j.outputs = [];
    j.data = null;
    j.warnings = [];
    if (
      !a.test &&
      !["internal_error", "waited_too_long", "access_ended"].includes(error?.code) &&
      !(gaveWay && ran === null)
    ) {
      const m = Math.max(
        LEAST_UNPAID,
        ran ? (j.price.unit === "run_minute" ? Math.round(ran / 0.6) / 100 : j.price.credits) : 0,
      ); /* in hundredths of a minute: a job stopped at 59.98 s has run one */
      count(j.c, m, 0);
      if (j.c.pass)
        j.c.pass.burnt += Math.max(
          LEAST_UNPAID,
          ran ? Math.round(ran / 0.6) / 100 : 0,
        ); /* a pass counts the time alone, also for a fixed price: five starts for each place and the brake of the team limit those */
    }
  }
  release(j);
  clearInterval(j.meter);
  for (const f of j.outputs) f.expires = j.expires ?? later(j.ttl);
  for (const f of j.files) if (f.with === j.id) f.expires = j.expires ?? later(j.ttl); // a file you sent on its own keeps its own 24 hours
  for (const go of j.waiters.splice(0)) go();
  if (!j.gone) tell(j);
  if (j.batch) look(j.batch);
  pump(a);
}
export function pump(a) {
  // A single job waits behind no batch.
  for (const j of [...a.jobs.values()].sort((x, y) => Number(!!x.batch) - Number(!!y.batch))) {
    if (j.status !== "queued") continue;
    const badJob = j.sources.find((x) => x.tool && ["failed", "canceled"].includes(x.status));
    const badFile = j.files.find((f) => f.status === "failed");
    const gone = [...j.files, ...j.sources.filter((x) => x.tool).flatMap((x) => x.outputs)].some(
      (f) => f.status === "deleted",
    );
    const jobGone = j.sources.find((x) => x.tool && x.gone);
    if (badJob) {
      const first = rootOf(badJob);
      end(
        j,
        "failed",
        err(
          "input_job_failed",
          `${first.id} did not succeed (${first.error?.code}), so this job had nothing to work on.`,
          "file",
        ),
      );
      continue;
    }
    if (jobGone) {
      end(
        j,
        "failed",
        err("input_job_failed", `${jobGone.id} was deleted, so this job had nothing to work on.`, "file"),
      );
      continue;
    }
    if (badFile) {
      end(j, "failed", {
        ...badFile.error,
        param: placeIn(j, badFile),
      });
      continue;
    }
    if (gone) {
      end(j, "failed", err("file_not_found", "The file was deleted before the job started.", "file"));
      continue;
    }
    if (
      Date.now() - Math.max(j.at, ...j.sources.map((x) => x.doneAt || 0)) > (3 * DAY * 1000) / SPEED &&
      j.sources.every((x) => !x.tool || FINAL.has(x.status))
    ) {
      end(j, "failed", err("waited_too_long", "It waited 3 days without starting."));
      continue;
    }
    if (j.sources.some((x) => (x.tool ? x.status !== "succeeded" : x.status !== "ready"))) continue;
    const run = [...a.jobs.values()].filter((x) => x.status === "running");
    const slow = unpaid(j.c) >= slowFrom(j.c);
    if (
      run.length >= limitsOf(a).running_jobs ||
      (slow && run.some((x) => group(x.c) === group(j.c))) ||
      (j.load !== "light" && run.filter((x) => x.load === j.load).length >= shareOf(a, j.load))
    )
      continue;
    const guests = run.filter((x) => isGuest(x.c));
    if (
      isGuest(j.c) &&
      (guests.length >= limitsOf(a).running_jobs / 2 ||
        (j.load !== "light" && guests.filter((x) => x.load === j.load).length >= shareOf(a, j.load) / 2))
    )
      continue; // all apps and web pages together: half
    begin(j);
  }
}
/** What holds for a pair of formats. Without a way from one to the other the file comes back as it was. */
const factsOf = (from, to) => cat.facts[from]?.[to] ?? cat.unchanged;
const runSeconds = (t, from, to) =>
  t.name !== "convert" || !from || !to ? t.max_run_seconds : factsOf(from, to).max_run_seconds; // video, sound and scans take longer
export const spans = (text, pages) =>
  text.split(",").map((x) => {
    const [, a, dash, b] = /^\s*(\d+)\s*(-)?\s*(\d*)\s*$/.exec(x);
    const end = dash ? (b ? +b : Math.max(+a, pages)) : +a;
    return [+a, end];
  }); // "8-" is page 8 to the end, "10-1" goes backwards
export const isVideo = (f) => (cat.mime[f] || "").startsWith("video/");
/** What a price counts, when that is not the minutes we work. */
const quantityOf = (j, file) => {
  const words = file ? acts(file) : "";
  if (j.price.unit === "page") return pagesIn(words);
  if (j.price.unit === "character") return j.body.text?.length ?? 1;
  if (j.price.unit === "media_minute") return Math.ceil((numberIn(words, /-(\d+)s\b/, 20, DAY) - 1) / 60);
  return 1;
};
export function begin(j) {
  const files = (j.files = j.sources.flatMap((x) => (x.tool ? main(x) : [x])));
  const first = files[0];
  try {
    for (const x of j.sources) {
      const place = x.tool && placeIn(j, main(x)[0]);
      if (x.tool && !["file", "files"].includes(place.split("[")[0]) && main(x).length > 1)
        throw err(
          "too_many_files",
          `"${place}" takes one file, and that job made ${main(x).length}. Use one of its file ids.`,
          place,
        );
    }
    if (j.sources.length && !files.length) throw err("no_input_files", "The other job made no files.", "file");
    check(j, files, false);
    for (const f of files) {
      if (/refused/.test(acts(f)))
        throw err(
          "content_refused",
          "We cannot work on this file. The law, safety or our rules forbid it.",
          placeIn(j, f),
        );
      if (/broken/.test(acts(f))) throw err("file_damaged", `${f.name} is broken and cannot be read.`, placeIn(j, f));
      if (/locked/.test(acts(f)) && !f.made) {
        if (f.format !== "pdf")
          throw err(
            "unsupported_file",
            `${f.name} is locked, and we can only unlock PDFs. Remove its password and send it again.`,
            placeIn(j, f),
          );
        if (j.body.password !== "secret")
          throw j.body.password
            ? err("password_wrong", "The password does not open the file.", "password")
            : err("password_required", `${f.name} is locked. Send its password in "password".`, "password");
      }
    }
  } catch (e) {
    // The API looks at the files once it has taken up the job, so by then the work has begun.
    Object.assign(j, { started: now(), t0: Date.now(), sec: 1 });
    return end(j, "failed", e.docs_url ? e : err("internal_error", String(e.message)));
  }
  const m = /-(\d+)(s|min)\b/.exec(files.map(acts).join(" ")) || [];
  j.sec = m[1]
    ? Math.min(DAY, +m[1] * (m[2] === "min" ? 60 : 1)) // more than a timer can count would be over at once
    : files.some((f) => /(^|\s)slow\b/.test(acts(f))) && !first.made
      ? 30
      : 1;
  if (j.tool === "convert" && factsOf(j.body.from_format || first.format, j.body.to).credits > 1) {
    const why = nextMinute(j, 1);
    if (why) return end(j, "failed", why);
  } // the second credit, now that we know what the file is
  const more = Math.ceil(quantityOf(j, first) / (j.price.unit_size ?? 1)) - 1;
  if (more > 0) {
    const why = nextMinute(j, more * j.price.extra_credits);
    if (why) return end(j, "failed", why);
  }
  const same = j.tool === "convert" && first.format === j.body.to && !cat.pairs[first.format]?.[first.format]; // pictures, video and audio are made again
  const sides = ["top", "bottom", "left", "right"].map((x) => j.body[`crop_${x}_mm`]);
  j.asIs =
    j.tool === "crop-pdf" && sides.some((x) => x !== undefined) && !sides.some(Boolean)
      ? "There was nothing to cut off, so it comes back as it was."
      : same
        ? `The file is ${j.body.to} already, so it comes back as it was.`
        : j.tool === "unlock-pdf" && !/locked/.test(acts(first))
          ? "The PDF was not locked, so it comes back as it was."
          : j.tool.startsWith("compress-") &&
              /tiny/.test(acts(first)) &&
              !j.body.width &&
              !j.body.height &&
              j.body.profile !== "archive"
            ? `We could not make it smaller, so it comes back as it was${j.tool === "compress-pdf" && j.body.password && !j.body.keep_password ? ", only without its lock" : ""}.`
            : null;
  j.status = "running";
  j.started = now();
  if (j.batch) look(j.batch);
  j.t0 = Date.now();
  j.ms = j.planned?.ms ?? (j.sec * 1000) / SPEED;
  const given = j.body.file_name && plainName(j.body.file_name);
  j.stem =
    (given
      ? ext(given)
        ? given
        : `${given}.x`
      : first?.name ||
        (j.body.url && `${new URL(j.body.url).hostname}.x`) ||
        (j.tool === "make-speech" ? "speech" : j.tool)
    ).replace(/\.[^.]+$/, "") || "result";
  const limit = Math.min(
    runSeconds(tools[j.tool], j.body.from_format || first?.format, j.body.to),
    j.c.a.test ? TEST_SECONDS : Infinity,
  );
  const step = (minute) => {
    // called at the start of every further minute
    if (FINAL.has(j.status)) return;
    if (minute * 60 >= limit)
      return end(j, "failed", err("time_limit_reached", `${j.tool} may work ${limit / 60} minutes at most.`));
    if (minute * 60 >= j.sec) return;
    const why = j.price.unit === "run_minute" && nextMinute(j, j.price.extra_credits);
    if (why) return end(j, "failed", why);
    j.meter = setTimeout(() => step(minute + 1), 60000 / SPEED);
  };
  if (j.sec > 60) j.meter = setTimeout(() => step(1), 60000 / SPEED);
  const why = j.planned?.error;
  if (why) {
    j.timer = setTimeout(() => end(j, why.code === "job_canceled" ? "canceled" : "failed", why), j.ms);
    return;
  }
  j.timer = setTimeout(() => finish(j, files), j.ms + (j.sec > 60 ? 5 : 0));
}
/** What a file asks for, by its first line or its name: never so much that the server has no memory left. */
const numberIn = (words, pattern, usual, most) => Math.min(most, Number(pattern.exec(words)?.[1] ?? usual));
const pagesIn = (words) => numberIn(words, /(\d+)-pages/, 1, 5000);
const bytesIn = (words) => numberIn(words, /(\d+)-bytes/, 0, Number.MAX_SAFE_INTEGER);
/** All results of a job lie in the memory of this server. */
const MOST_MADE = 64 * MB;
/** A value that a field of `data` could have, from what the API says about it. */
const exampleValue = (schema, pages) => {
  const kind = [].concat(schema.type)[0];
  if (kind === "array") return schema.items ? [exampleValue(schema.items, pages)] : [];
  if (kind === "object")
    return Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([name, one]) => [name, exampleValue(one, pages)]),
    );
  const said = schema.enum?.[0] ?? schema.examples?.[0];
  return said ?? { string: "example", integer: pages, number: 1.5, boolean: false }[kind] ?? null;
};

/** What is in a result. Only a file whose name asks for a size of its own is never a real one. */
const contentOf = (j, first, to, text, size) => {
  if (j.asIs) return first.bytes;
  return (ways.givesRealFiles && !size && exampleOf(to)) || madeUp(text, size);
};
/** Text, and as many numbered lines behind it as the size asks for: a piece that is missing or stands twice shows. */
const madeUp = (text, size) => {
  if (!size) return Buffer.from(text);
  const all = Buffer.alloc(size);
  for (let at = all.write(text), line = 0; at < size; line++)
    at += all.write(`${String(line).padStart(15, "0")}\n`, at);
  return all;
};
export function finish(j, files) {
  if (FINAL.has(j.status)) return;
  const t = tools[j.tool];
  const pages = pagesIn(files[0] ? acts(files[0]) : "");
  const first = files[0];
  const named = typeof j.body.pages === "string" ? spans(j.body.pages, pages) : [[1, pages]];
  const past = named.some((x) => Math.max(...x) > pages);
  const asked = [
    ...new Set(
      named.flatMap(([a, b]) => {
        const o = [];
        for (let i = Math.min(a, b); i <= Math.min(Math.max(a, b), pages); i++) o.push(i);
        return o;
      }),
    ),
  ].sort((x, y) => x - y); // in the order of the file, each once
  const skipped = `The file has ${pages} page${pages === 1 ? "" : "s"}. What you asked for past the end was skipped.`;
  const warn = (code, message) => {
    if (!j.warnings.some((w) => w.code === code)) j.warnings.push({ code, message });
  };
  if (past) warn("pages_skipped", skipped);
  if (first && !asked.length)
    return end(
      j,
      "failed",
      err(
        "no_such_page",
        `The file has ${pages} page${pages === 1 ? "" : "s"}, and you asked for ${j.body.pages}.`,
        "pages",
      ),
    );
  const b = j.body;
  const long = /-(\d+)(s|min)\b/.exec(first ? acts(first) : "");
  const secs = long ? +long[1] * (long[2] === "min" ? 60 : 1) : 20;
  const W = 4000;
  const H = 3000;
  const out = (m) => end(j, "failed", err("outside_file", m, null)); // every sample picture is 4000 x 3000
  if (b.start_seconds >= secs)
    return out(`The recording is ${secs} seconds long, and you asked to start at ${b.start_seconds}.`);
  if (b.crop_x >= W || b.crop_y >= H)
    return out(`The picture is ${W} x ${H}, and the part you asked for lies outside it.`);
  if ((b.crop_x || 0) + (b.crop_width || 0) > W || (b.crop_y || 0) + (b.crop_height || 0) > H)
    warn("crop_cut", `The picture is ${W} x ${H}. What reached past its edge was cut off there.`);
  if (
    297 - (b.crop_top_mm || 0) - (b.crop_bottom_mm || 0) < 13 ||
    210 - (b.crop_left_mm || 0) - (b.crop_right_mm || 0) < 13
  )
    return out("The page is 210 x 297 mm, and less than 13 mm of it would be left.");
  if (j.tool === "delete-pdf-pages" && asked.length >= pages)
    return end(
      j,
      "failed",
      err(
        "cannot_make_result",
        `The file has ${pages} page${pages === 1 ? "" : "s"}, and none would be left.`,
        "pages",
      ),
    );
  const cuts = b.ranges && spans(b.ranges, pages);
  const parts = cuts?.filter((x) => Math.min(...x) <= pages);
  if (parts && !parts.length)
    return end(
      j,
      "failed",
      err(
        "no_such_page",
        `The file has ${pages} page${pages === 1 ? "" : "s"}, and you asked for ${b.ranges}.`,
        "ranges",
      ),
    );
  if (cuts?.some((x) => Math.max(...x) > pages)) warn("pages_skipped", skipped);
  if (b.order) {
    const row = spans(b.order, pages);
    const left = row.reduce((n, x) => n + Math.max(0, Math.min(Math.max(...x), pages) - Math.min(...x) + 1), 0);
    if (!left)
      return end(
        j,
        "failed",
        err(
          "no_such_page",
          `The file has ${pages} page${pages === 1 ? "" : "s"}, and you asked for ${b.order.slice(0, 100)}.`,
          "order",
        ),
      );
    if (left > 5000)
      return end(
        j,
        "failed",
        err("too_many_pages", `This order would make ${left} pages, and 5,000 are the most.`, "order"),
      );
    if (row.some((x) => Math.max(...x) > pages)) warn("pages_skipped", skipped);
  }
  if (j.c.a.test && files.some((f) => /huge/.test(acts(f))))
    return end(
      j,
      "failed",
      err("result_too_large", `A test job makes ${TEST_BYTES / MB} MB at most. With a live key it is more.`),
    );
  if (files.some((f) => /fonts/.test(acts(f))))
    warn("font_replaced", 'The font "Example Sans" is neither in the file nor here, so another one stands in.');
  if (files.some((f) => /signed/.test(acts(f))) && t.returns_files)
    warn("signature_broken", "The file was signed, and a changed file no longer fits its signature.");
  if (j.tool === "capture-webpage" && /\/(404|500)$/.test(bare(b.url)))
    return end(
      j,
      "failed",
      err(
        "file_unreachable",
        `The page answered ${bare(b.url).slice(-3)}, so there is nothing to capture.`,
        "url",
        /500$/.test(bare(b.url)),
      ),
    );
  for (const f of files)
    for (const [w, code, message] of [
      [/blank/, "nothing_found", `${f.name} holds nothing for ${j.tool} to work on.`],
      [/impossible/, "cannot_make_result", `${f.name} is fine, but this result cannot be made from it.`],
    ])
      if (w.test(acts(f)) && t.error_codes.includes(code)) return end(j, "failed", err(code, message, "file"));
  if (j.tool === "read-bank-statement" && pages > 500)
    return end(
      j,
      "failed",
      err("too_many_pages", `The file has ${pages} pages, and we read no statement with more than 500 pages.`, "file"),
    );
  const given = first?.format;
  const to =
    j.body.to ||
    (j.asIs
      ? given
      : t.input_schema.properties.to?.default && j.tool !== "clean-audio"
        ? t.input_schema.properties.to.default
        : j.tool === "clean-audio"
          ? ["mp3", "wav", "m4a", "flac"].includes(given)
            ? given
            : "mp3"
          : t.gives === "same as the file"
            ? given
            : t.gives.startsWith("jpg for a jpg")
              ? given === "jpg"
                ? "jpg"
                : "png"
              : t.gives);
  if (t.returns_files) {
    const picture = ["jpg", "png", "webp", "gif", "tiff", "bmp", "avif", "svg"].includes(to);
    const text = to === "pdf" ? "%PDF-1.7\n" : "";
    const book = j.tool === "convert" && to === "csv" && ["xlsx", "xls", "ods", "numbers", "et"].includes(first.format);
    const many = book
      ? b.sheet
        ? 1
        : 2
      : j.tool === "convert"
        ? first.format === "pdf" && picture
          ? asked.length
          : 1
        : j.tool === "split-pdf"
          ? parts
            ? parts.length
            : Math.ceil(pages / (j.body.every || 1))
          : j.tool === "extract-pdf-images"
            ? 3
            : 1;
    const most = mostMade(j.c.a);
    if (j.c.a.test && many > 100)
      return end(
        j,
        "failed",
        err(
          "result_too_large",
          `This would make ${many} files, and a job of a test key makes 100 at most. Ask for fewer pages.`,
        ),
      );
    if (many > most.files)
      return end(
        j,
        "failed",
        err(
          "result_too_large",
          `This would make ${many} files, and a job makes ${most.files} at most${j.c.a.bought ? "" : " for a team that has never bought credits"}, and ${most.bytes / 1024 / MB} GB together. Ask for fewer pages.`,
        ),
      );
    const size = bytesIn(files[0] ? acts(files[0]) : "");
    if (many * size > MOST_MADE)
      return end(
        j,
        "failed",
        err("result_too_large", `The test server makes ${MOST_MADE / MB} MB at most in one job.`),
      );
    const example = ways.givesRealFiles && !j.asIs ? exampleOf(to) : null;
    if (b.max_bytes && b.max_bytes < Math.max(SMALLEST, example?.length ?? 0))
      return end(
        j,
        "failed",
        err("cannot_fit_size", `We could not make it as small as ${b.max_bytes} bytes.`, "max_bytes"),
      );
    if (j.asIs) warn("unchanged", j.asIs);
    const paged = j.tool === "convert" && first.format === "pdf" && picture;
    const stem = j.stem;
    for (let i = 1; i <= many; i++)
      j.outputs.push(
        addFile(
          j.c,
          `${cut(stem, 235)}${many > 1 ? `-${book ? ["Budget", "Costs"][i - 1] : paged ? asked[i - 1] : i}` : ""}.${to === "pdfa" ? "pdf" : to}`,
          {
            made: true,
            format: to,
            bytes: contentOf(
              j,
              first,
              to,
              `${text}${j.tool} result ${i} of ${many}, made from ${files.map((f) => f.name).join(", ") || (j.body.url ? bare(j.body.url) : "a text")}\n`,
              size,
            ),
            page: paged ? asked[i - 1] : j.tool === "split-pdf" && !parts && (j.body.every || 1) === 1 ? i : null,
          },
        ),
      );
    if (j.tool === "transcribe")
      for (const [format, label, words] of [
        ["srt", "srt", "1\n00:00:00,000 --> 00:00:01,000\nWords heard.\n"],
        ["json", "data", '{"segments":[{"start":0,"end":1,"text":"Words heard."}]}'],
      ])
        j.outputs.push(
          addFile(j.c, `${cut(stem, 235)}.${format}`, {
            made: true,
            format,
            label,
            bytes: Buffer.from(words),
          }),
        );
    if (j.tool === "ocr-pdf")
      j.outputs.push(
        addFile(j.c, `${cut(stem, 235)}.txt`, {
          made: true,
          format: "txt",
          label: "text",
          bytes: Buffer.from("Text found in the file.\n"),
        }),
      );
  }
  const type = (cat.mime[first?.format] || "").split("/")[0];
  const seen = type === "image" || type === "video";
  const heard = type === "audio" || type === "video";
  if (b.sheet && !["1", "2", "Budget", "Costs"].includes(b.sheet))
    return end(
      j,
      "failed",
      err("nothing_found", `There is no sheet "${b.sheet}". The file has: Budget, Costs.`, "sheet"),
    ); // every sample workbook has these two
  const details = {
    removed: [
      {
        kind: "location",
        count: 2,
        fields: [
          { name: "GPSPosition", label: "GPS Position", value: "51.556000 N, 0.165000 W" },
          { name: "City", label: "City", value: "London" },
        ],
      },
      { kind: "camera", count: 1, fields: [{ name: "Model", label: "Camera Model Name", value: "iPhone 17" }] },
    ],
    left: [
      {
        kind: "color_profile",
        count: 1,
        fields: [{ name: "ProfileDescription", label: "Profile Description", value: "Display P3" }],
      },
    ],
  };
  const known = {
    ...(j.tool === "remove-metadata"
      ? { ...details, sha256_before: sha(first.bytes), sha256_after: sha(j.outputs[0].bytes) }
      : {}),
    format: first?.format,
    text: "Text found in the file.",
    http_status: 200,
    final_url: j.body.url && bare(j.body.url),
    ...(j.tool === "file-info"
      ? {
          page_count: first.format === "pdf" ? pages : null,
          width: seen ? W : null,
          height: seen ? H : null,
          duration_seconds: heard ? secs : null,
          video_codec: type === "video" ? "h264" : null,
          audio_codec: heard ? "aac" : null,
        }
      : {}),
  };
  if (t.returns_data)
    j.data = Object.fromEntries(
      Object.entries(t.data_schema.properties).map(([k, s]) => [k, k in known ? known[k] : exampleValue(s, pages)]),
    );
  if (!j.delivery || !main(j).length) return end(j, "succeeded");
  j.status = "delivering";
  deliver(j, main(j), () => end(j, "succeeded"));
}
export const waitFor = (j, s) =>
  FINAL.has(j.status) || !s ? null : Promise.race([new Promise((r) => j.waiters.push(r)), sleep(s * 1000)]);
