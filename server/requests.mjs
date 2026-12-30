// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import crypto from "node:crypto";
import {
  caller,
  callers,
  demo,
  demoTest,
  ended,
  marks,
  may,
  minutesLeft,
  passes,
  stopped,
  stoppedApps,
  theDay,
  today,
  unpaid,
  whichStopped,
  worlds,
} from "./accounts.mjs";
import {
  base,
  DAY,
  FINAL,
  fmt,
  half,
  has,
  iso,
  LEAST_OPENED,
  LIMITS,
  lasting,
  later,
  limitsOf,
  MB,
  newId,
  newSecret,
  nextNumber,
  now,
  sha,
} from "./basics.mjs";
import { cancelBatch, findZip, pauseOf, readBatch, results, startBatch, waitForBatch, zipLink } from "./batches.mjs";
import { cat, spec, specText, tools } from "./catalogue.mjs";
import { clean } from "./check-body.mjs";
import { err, Fail, near } from "./errors.mjs";
import {
  addFile,
  alive,
  arrived,
  came,
  ext,
  fetchLink,
  hour,
  lastByte,
  link,
  mayCome,
  nameOf,
  onlySamples,
  over,
  partSize,
  past,
  showFile,
  takePart,
} from "./files.mjs";
import { addFont, showFont } from "./fonts.mjs";
import { credits, end, main, midnight, officePdf, pump, runSeconds, showJob, start, waitFor } from "./jobs.mjs";
import { once, print } from "./repeat-keys.mjs";
import {
  apart,
  attempt,
  callOnce,
  FOR_GOOD,
  fitting,
  goodHeaders,
  hookInput,
  JOB_EVENTS,
  off,
  onlyHttps,
  PUBLIC_KEYS,
  say,
  showDelivery,
  showHook,
  startCounting,
  stopTries,
  turn,
} from "./webhooks.mjs";
import { zip } from "./zip.mjs";

/** main.mjs has read all of it already. */
export const readBody = async (req, most) => {
  if (req.size > most)
    throw new Fail(
      "request_too_large",
      `Over ${Math.round(most / MB)} MB in one request. Use POST /v1/files/start-upload.`,
    );
  return req.bytes;
};
export async function parse(req, form) {
  const ct = req.headers["content-type"] || "";
  const isForm = /^multipart\/form-data|^application\/x-www-form-urlencoded/.test(ct);
  const plain = !/^multipart/.test(ct);
  if (ct && !isForm && !/json|^text\/plain/.test(ct))
    throw new Fail(
      "unsupported_media_type",
      `Send ${form === "only" ? "a form upload" : "application/json"}, not ${ct.split(";")[0]}.`,
    );
  if (isForm && !form)
    throw new Fail(
      "unsupported_media_type",
      "This call takes application/json. To send a file as a form: POST /v1/files.",
    );
  if (!isForm && form === "only")
    throw new Fail(
      "unsupported_media_type",
      'This call takes a form upload with "file". For a link: POST /v1/files/import. For a big file: POST /v1/files/start-upload.',
    );
  const raw = await readBody(req, isForm ? 99 * MB : 14 * MB);
  if (!isForm || (plain && /^\s*\{/.test(raw.subarray(0, 64).toString()))) {
    /* curl without a header says "form" and sends JSON */ if (!raw.length) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new Fail("invalid_request", "The body is not valid JSON.");
    }
  }
  let fd;
  try {
    fd = await new Response(raw, { headers: { "content-type": ct } }).formData();
  } catch {
    throw new Fail("invalid_request", "The form cannot be read.");
  }
  let sum = 0;
  for (const v of fd.values())
    if (typeof v !== "string" && (sum += v.size) > 95 * MB)
      throw new Fail("request_too_large", "Files in one form can be 95 MB together. Use POST /v1/files/start-upload.");
  const o = Object.create(null);
  for (const [k0, v] of fd) {
    const k = k0.replace(/\[\d*\]$/, "");
    const x = typeof v === "string" ? v : { name: v.name, type: v.type, bytes: Buffer.from(await v.arrayBuffer()) };
    o[k] = k in o ? [].concat(o[k], x) : k === "files" && typeof x !== "string" ? [x] : x;
  }
  return o;
}
export function sendBytes(req, res, bytes, name, type) {
  const head = {
    "content-type": type,
    "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "accept-ranges": "bytes",
    "cache-control": "private, no-store, no-transform",
    "x-robots-tag": "noindex",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
  };
  const only = req.method === "HEAD";
  const r = /^bytes=(\d*)-(\d*)$/.exec(only ? "" : req.headers.range || ""); // a Range counts for GET alone
  if (r && (r[1] || r[2])) {
    const a = r[1] ? +r[1] : Math.max(0, bytes.length - +r[2]);
    const b = r[1] && r[2] ? Math.min(+r[2], bytes.length - 1) : bytes.length - 1;
    if (a > b)
      throw new Fail(
        "range_not_satisfiable",
        `This file has ${bytes.length} bytes, and the first one you asked for is number ${a}. Ask within the size in Content-Range.`,
        "Range",
        { "content-range": `bytes */${bytes.length}` },
      );
    res.writeHead(206, { ...head, "content-range": `bytes ${a}-${b}/${bytes.length}`, "content-length": b - a + 1 });
    return res.end(only ? undefined : bytes.subarray(a, b + 1));
  }
  res.writeHead(200, { ...head, "content-length": bytes.length });
  res.end(only ? undefined : bytes);
}
export function page(list, u, show, at = (x) => x.n ?? 0) {
  // never more than about 1 MB, so a page can hold fewer than you asked for. The cursor is a place in the order, not a row: rows may leave the list while you page
  const limit = u.searchParams.get("limit") ?? "20";
  const from = u.searchParams.get("cursor");
  if (!/^\d+$/.test(limit) || +limit < 1 || +limit > 100)
    throw new Fail("invalid_option", '"limit" must be 1 to 100.', "limit");
  let i = 0;
  if (from) {
    const [, sort, id] = /^(\d+):(\w+)$/.exec(Buffer.from(from, "base64url").toString()) || [];
    if (!id) throw new Fail("invalid_option", "This cursor is not one of ours. Start again without it.", "cursor");
    i = list.findIndex((x) => x.id === id) + 1;
    if (!i) {
      i = list.findIndex((x) => at(x) < +sort);
      if (i < 0) i = list.length;
    }
  }
  const data = [];
  let size = 0;
  for (; i < list.length && data.length < +limit; i++) {
    const x = show(list[i]);
    size += JSON.stringify(x).length;
    if (data.length && size > MB) break;
    data.push(x);
  }
  return {
    data,
    next_cursor: i < list.length ? Buffer.from(`${at(list[i - 1])}:${list[i - 1].id}`).toString("base64url") : null,
  };
}
export const short = (t) => ({
  name: t.name,
  title: t.title,
  description: t.description,
  accepts: t.accepts,
  min_files: t.min_files,
  max_files: t.max_files,
  returns_files: t.returns_files,
  returns_data: t.returns_data,
  price: t.price,
  max_file_size: t.max_file_size,
  max_run_seconds: t.max_run_seconds,
  stage: t.stage,
  ends_at: t.ends_at,
  replaced_by: t.replaced_by,
  docs_url: t.docs_url,
});
export const input = (n) => spec.components.schemas[n];
export const PDFS = (f) => !f || f === "pdf";
export const WHEN = {
  password_required: PDFS,
  password_wrong: PDFS,
  too_many_pages: PDFS,
  no_such_page: PDFS,
  cannot_fit_size: (_f, p) => "max_bytes" in p,
  outside_file: (_f, p) => "start_seconds" in p || "crop_x" in p,
}; // which reasons of convert fit a pair of formats

/** A batch as the API shows it: `failures` only when it is read alone. */
export const showBatch = (batch, c = null, isInList = false) => {
  const count = (...states) => batch.jobs.filter((j) => states.includes(j.status)).length;
  const failed = batch.jobs.filter((j) => j.status === "failed");
  return {
    id: batch.id,
    tool: batch.tool,
    status: batch.status,
    counts: {
      total: batch.jobs.length,
      queued: count("queued"),
      running: count("running", "delivering"),
      succeeded: count("succeeded"),
      failed: failed.length,
      canceled: count("canceled"),
    },
    failures: isInList
      ? null
      : failed.slice(0, 100).map((j) => ({
          batch_index: j.batch_index,
          job_id: j.id,
          name: j.files[0]?.name ?? null,
          reference: j.reference,
          error: j.error,
        })),
    download_url: zipLink(batch, () => base, c),
    credits: batch.jobs.reduce((sum, j) => sum + j.credits, 0),
    reference: batch.reference,
    flow: batch.flow,
    test: batch.c.a.test,
    created_at: batch.created,
    started_at: batch.started,
    finished_at: batch.finished,
    expires_at: batch.expires,
  };
};
const isZipHere = (batch) => batch.expires && Date.parse(batch.expires) > Date.now() && results(batch);

export async function handle(req, res) {
  const u = new URL(req.url, base);
  const p = u.pathname.replace(/\/+$/, "").split("/").slice(1);
  const m = req.method === "HEAD" && p[0] === "v1" ? "GET" : req.method;
  const g = (n) => u.searchParams.get(n) || null;
  const send = (code, o, h = {}) => {
    res.writeHead(code, { ...(o === undefined ? {} : { "content-type": "application/json" }), ...h });
    res.end(o === undefined ? undefined : JSON.stringify(o));
  };
  if (m === "OPTIONS")
    return send(204, undefined, {
      "access-control-allow-methods": "GET,HEAD,POST,PUT,PATCH,DELETE",
      "access-control-allow-headers":
        "authorization,content-type,idempotency-key,novitora-client,prefer,range,if-range,if-none-match",
      "access-control-max-age": "86400",
    });
  const same = (x) => {
    const l = req.headers["if-none-match"];
    if (!l || !(l.trim() === "*" || l.split(",").some((t) => t.trim().replace(/^W\//, "") === `"${x.id}"`)))
      return false;
    res.writeHead(304, { etag: `"${x.id}"` });
    res.end();
    return true;
  }; // you have these bytes: none go out, and none are counted
  // links that work without a key. All of them together give out so many bytes a day
  const give = (w, bytes, x, how = "link") => {
    // by link and by key are counted apart (with a key a quarter), and no single file takes more than a tenth by link
    const tag = `"${x.id}"`;
    if (req.headers["if-range"] && req.headers["if-range"] !== tag) delete req.headers.range;
    res.setHeader("etag", tag); // the bytes of an id never change
    if (w.down.day !== today()) w.down = { day: today(), link: 0, key: 0, passes: 0, apps: 0, files: new Map() };
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    const asked =
      req.method === "HEAD"
        ? 0
        : r && (r[1] || r[2])
          ? r[1]
            ? Math.max(0, Math.min(r[2] ? +r[2] : bytes - 1, bytes - 1) - r[1] + 1)
            : Math.min(+r[2], bytes)
          : bytes;
    const one = w.down.files.get(x.id) || 0;
    const counted = how === "link" && asked ? Math.max(LEAST_OPENED, asked) : asked;
    const day = limitsOf(w).downloaded_bytes_per_day;
    const pass = x.pass || x.c?.pass || String(x.by || "").startsWith("pass_");
    const its = pass && [...passes.values()].find((w) => w.c.id === x.by);
    if (its && its.down + counted > Math.max(1024 * MB, 10 * its.max_file_size))
      throw new Fail("download_limit_reached", "The files of this pass were downloaded too often.", null, midnight());
    if (
      w.down[how] + counted > (how === "key" ? day / 4 : day) ||
      (how === "link" && one + counted > Math.max(day / 10, bytes, LEAST_OPENED)) ||
      (pass && w.down.passes + counted > day / 5) ||
      (x.app && w.down.apps + counted > day / 2)
    )
      throw new Fail(
        "download_limit_reached",
        how === "link" && one + counted > day / 10
          ? "This file was downloaded too often today. Try again after midnight UTC, or read it with your key."
          : "These files were downloaded too often today. Try again after midnight UTC.",
        null,
        midnight(),
      );
    w.down[how] += counted;
    if (how === "link") w.down.files.set(x.id, one + counted);
    if (pass) w.down.passes += counted;
    if (x.app) w.down.apps += counted;
    if (its) its.down += counted;
  };
  const home = (f) => worlds.find((w) => w.files.get(f.id) === f || w.jobs.get(f.id) === f);
  if (p[0] === "_sample")
    return sendBytes(req, res, Buffer.from("%PDF-1.7\na small sample file\n"), "invoice.pdf", "application/pdf"); // what the link of a sample event opens
  if (p[0] === "_files" || p[0] === "_zip") {
    const gone = () => {
      throw new Fail("not_found", "This link has run out. Read the job again, or run it again.");
    };
    if (p[0] === "_files") {
      const f = worlds.flatMap((w) => [...w.files.values()]).find((f) => f.token === p[1]);
      return f && link(f) && !stopped(home(f), f)
        ? same(f) ||
            ((give(home(f), f.size, f), true) &&
              sendBytes(req, res, f.bytes, f.name, cat.mime[f.format] || "application/octet-stream"))
        : gone();
    }
    const batch = findZip(p[1]);
    if (batch) {
      const files = isZipHere(batch);
      if (!files || stopped(batch.c.a, batch)) return gone();
      if (same(batch)) return;
      const bytes = zip(files);
      give(batch.c.a, bytes.length, batch);
      return sendBytes(req, res, bytes, `${batch.tool}.zip`, "application/zip");
    }
    const j = worlds.flatMap((w) => [...w.jobs.values()]).find((j) => j.zip === p[1]);
    return j && main(j).length && main(j).every(alive) && !stopped(home(j), j)
      ? same(j) ||
          ((give(
            home(j),
            main(j).reduce((n, f) => n + f.size, 0),
            j,
          ),
          true) &&
            sendBytes(req, res, zip(main(j)), `${j.stem}.zip`, "application/zip"))
      : gone();
  }
  // 409: another length, or other bytes for a file that is complete. 404: the address has run out, or the file was deleted
  if (p[0] === "_upload" && m === "PUT") {
    const [token, until] = (p[1] ?? "").split("-");
    const f = worlds.flatMap((w) => [...w.files.values()]).find((f) => f.token === token);
    const i = +p[2] - 1;
    if (!f?.up || f.status === "deleted" || !(i in f.up.parts) || !(+until * 1000 > Date.now() && +until <= hour()))
      return send(404, undefined);
    const b = await readBody(req, 100 * MB);
    const w = worlds.find((w) => w.files.get(f.id) === f);
    if (f.status !== "uploading")
      return send(
        b.length === partSize(f, i) &&
          (f.sha256 || f.bytes?.subarray(i * f.up.part_size, i * f.up.part_size + b.length).equals(b))
          ? 200
          : 409,
        undefined,
      );
    if (b.length !== partSize(f, i))
      throw new Fail("file_not_uploaded", `Part ${i + 1} should have ${partSize(f, i)} bytes and ${b.length} arrived.`);
    if (!f.up.parts[i]) came(w, b.length, f);
    takePart(f, i, b);
    arrived(f);
    lastByte(w, f);
    return send(200, undefined, { etag: `"${crypto.createHash("md5").update(b).digest("hex")}"` });
  }
  // What a person does with a key on the website: docs/faults.md
  if (p[0] === "_website" && m === "POST") {
    if (p[1] === "make") {
      const text = `nvt_live_eu_${p[2]}`;
      callers[text] = caller(demo, "key", p[2]);
      return send(200, { key: text });
    }
    // the old text is refused: what waits ends free (the youngest first, so that a chain says of every job why, not "the one before it failed"), what runs ends normally, its passes stop, and nobody calls the addresses its jobs named
    const k = has(callers, p[2]) ? callers[p[2]] : null;
    const app = k?.type === "app";
    const how = app ? "was disconnected" : p[1] === "off" ? "was switched off" : "was changed";
    if (!k || !["off", "on", "change", "over", "ends"].includes(p[1]) || (app && ["over", "ends"].includes(p[1])))
      return send(404, undefined);
    if (p[1] === "on") {
      k.off = false;
      k.ends = k.day = null;
      if (g("scopes")) k.scopes = g("scopes").split(",");
      return send(204, undefined);
    }
    if (p[1] === "over" || p[1] === "ends") {
      /* at its end the key and its passes stop, what they started goes on */ k.ends =
        p[1] === "over" ? now() : g("at") || null;
      k.day = g("day") || null; /* the day the person picked: by our clock it can be the next one already */
      return send(204, undefined);
    }
    let text = null;
    if (p[1] === "off") k.off = true;
    else {
      text = `nvt_live_eu_${crypto.randomBytes(12).toString("hex")}`;
      callers[text] = k;
      delete callers[p[2]];
    }
    const its = (x) => (app ? x.by === k.sees : x.key === k.id);
    for (const w of passes.values()) if (w.c.maker === k) w.gone = true;
    for (const h of k.a.hooks.values())
      if (h.enabled && (app ? its(h) : g("webhooks") === "stop" && (its(h) || h.setter.id === k.id)))
        off(k.a, h, app ? "app_disconnected" : "key_off");
    for (const d of k.a.deliveries)
      if (!d.hook && !d.sample && d.status === "pending" && its(d.j)) {
        clearTimeout(d.timer);
        d.ended = true;
        if (!d.busy) d.turn++;
        d.status = "failed";
        d.next = null;
        d.why = `The ${k.type} that started this job ${how}.`;
      }
    const l = [...k.a.jobs.values()].filter(its);
    for (const x of [...l, ...[...k.a.batches.values()].filter(its)]) x.keyOff = true;
    for (const j of l.reverse())
      if (j.status === "queued")
        end(
          j,
          "failed",
          err(
            "access_ended",
            `The ${k.type} "${k.name}" ${how} while this job was waiting. Send it again with ${app ? "a sign-in" : "a key"} that works.`,
          ),
        );
    return send(200, { key: text });
  }
  if (p[0] === "_switch" && m === "POST") {
    // an app is stopped in all teams at once, whoever connected it; a team with its live and its test keys
    const k = has(callers, p[2]) ? callers[p[2]] : null;
    const stop = p[1] === "stop";
    if (!k || !["stop", "let-in"].includes(p[1])) return send(404, undefined);
    if (k.type === "app")
      for (const x of Object.values(callers)) {
        if (x.type === "app" && x.name === k.name) stop ? stoppedApps.add(x.sees) : stoppedApps.delete(x.sees);
      }
    else for (const w of [demo, demoTest].includes(k.a) ? [demo, demoTest] : [k.a]) w.stopped = stop;
    if (stop)
      for (const w of worlds)
        for (const j of [...w.jobs.values()].reverse())
          if (j.status === "queued" && stopped(w, j))
            end(
              j,
              "failed",
              err(
                "access_ended",
                `We stopped this ${whichStopped(w)} while the job was waiting. Write to us at support@novitora.com.`,
              ),
            );
    return send(204, undefined);
  }
  const nothing = () => {
    throw new Fail("not_found", `There is no ${m} ${u.pathname}. See https://novitora.com/docs/api.`);
  };
  if (p[0] !== "v1") nothing();
  const [, what, id, sub] = p;
  if (p.length > 4) nothing();
  if (what === "openapi.json" && m === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(specText);
  }
  if (what === "webhook-public-keys" && !id && m === "GET") return send(200, { public_keys: PUBLIC_KEYS }); // nothing secret, so no key
  const said =
    Object.entries(spec.paths)
      .find(
        ([t, o]) => o[m.toLowerCase()] && new RegExp(`^${t.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(`/${p.join("/")}`),
      )?.[1]
      [m.toLowerCase()]?.parameters?.map((x) => (x.$ref ? spec.components.parameters[x.$ref.split("/").pop()] : x))
      .filter((x) => x.in === "query")
      .map((x) => x.name) || (what === "tools" && m === "POST" && has(tools, id) ? ["wait"] : []);
  const slip = (code) => (sub === "result" ? "invalid_request" : code); // the 422 of /result says that the job failed
  for (const [n, v] of u.searchParams) {
    if (!said.includes(n) && !(id === "convert" && ["from_format", "to"].includes(n)))
      throw new Fail(slip("unknown_option"), `There is no "${n}" here.${near(n, said)}`, n);
    if (!v.trim())
      throw new Fail(slip("invalid_option"), `"${n}" has no value. Leave it out, or say what you look for.`, n);
  } // a filter with a typing mistake would give back everything
  if (what === "formats" && m === "GET" && !id)
    return send(200, {
      data: Object.entries(cat.pairs)
        .filter(([s, t]) => (!g("from_format") || s === fmt(g("from_format"))) && (!g("to") || has(t, fmt(g("to")))))
        .map(([s, t]) => ({
          name: s,
          content_type: cat.mime[s],
          converts_to: Object.keys(t),
          max_file_size: cat.sizes[s],
        })),
      next_cursor: null,
    });
  const theTool = () =>
    has(tools, id)
      ? tools[id]
      : (() => {
          throw new Fail("not_found", `There is no tool "${id}".${near(id, Object.keys(tools))}`);
        })();
  if (what === "tools" && m === "GET" && !sub) {
    if (!id)
      return send(200, {
        data: Object.values(tools)
          .filter((t) => !g("accepts") || t.accepts.includes(fmt(g("accepts"))))
          .map(short),
        next_cursor: null,
      });
    const t = theTool();
    const from = g("from_format") && fmt(g("from_format"));
    const to = g("to") && fmt(g("to"));
    let s = t.input_schema;
    let accepts = t.accepts;
    if (id === "convert" && (from || to)) {
      if (from && !has(cat.pairs, from))
        throw new Fail("unsupported_conversion", `We do not read "${from}" files.`, "from_format");
      if (from && to && !cat.pairs[from][to] && (from !== to || cat.pairs[from].zip || cat.pairs[from]["7z"]))
        throw new Fail("unsupported_conversion", `We cannot turn ${from} into ${to}.`, "to");
      const ways = Object.values(from ? { x: cat.pairs[from] } : cat.pairs)
        .flatMap((x) => Object.entries(x))
        .filter(([k]) => !to || k === to);
      accepts = from ? [from] : t.accepts.filter((one) => Object.hasOwn(cat.pairs[one] ?? {}, to));
      const keep = new Set(ways.flatMap(([, o]) => o));
      if (!ways.length && from !== to) throw new Fail("unsupported_conversion", `We cannot make "${to}" files.`, "to");
      s = {
        ...s,
        properties: Object.fromEntries(
          Object.entries(s.properties)
            .filter(
              ([k]) =>
                ["file", "to", "from_format", "file_name"].includes(k) ||
                (k === "password" && (!from || from === "pdf")) ||
                (k === "files" &&
                  accepts.some((f) => cat.join.from.includes(f)) &&
                  (!to || cat.join.to.includes(to))) ||
                keep.has(k),
            )
            .map(([k, v]) =>
              k === "to" ? [k, { ...v, enum: to ? [to] : [...new Set(ways.map((x) => x[0]))] }] : [k, v],
            ),
        ),
      };
    }
    const convert = id === "convert";
    return send(200, {
      ...short({ ...t, accepts }),
      price: convert && from && to && officePdf(from, to) ? { ...t.price, credits: 2 } : t.price,
      max_run_seconds: convert && from && to ? runSeconds(t, from, to) : t.max_run_seconds,
      max_file_size: convert && from ? cat.sizes[from] : t.max_file_size,
      notes: [...t.notes],
      file_fields: t.file_fields
        .filter((field) => field.name in s.properties)
        .map((field) => ({
          ...field,
          accepts: field.accepts.filter((f) => accepts.includes(f)),
        })),
      needs_one_of: t.needs_one_of.filter((name) => name in s.properties),
      input_schema: s,
      settings_schema: t.settings_schema,
      data_schema: t.data_schema,
      error_codes: t.error_codes.filter(
        (e) => id !== "convert" || !(from || to) || !WHEN[e] || WHEN[e](from, s.properties),
      ),
    });
  }

  // who is calling, may they, and not too often
  const bearer = /^(?:Bearer\s+)?(\S+)$/i.exec((req.headers.authorization || "").trim())?.[1];
  const pass = passes.get(bearer);
  const c = pass?.c || (has(callers, bearer) ? callers[bearer] : null);
  const write = m !== "GET";
  const light = m === "DELETE" || sub === "cancel"; // stopping work is never held up by starting it
  if (!c || (c.off && !pass))
    throw new Fail(
      "invalid_credentials",
      bearer ? "This key or token is not valid." : "Send your key in the header: Authorization: Bearer nvt_live_eu_…",
    );
  if (!pass && ended(c))
    throw new Fail(
      "invalid_credentials",
      `This key ended on ${theDay(c.day || c.ends)}. ${Date.now() - Date.parse(c.ends) < 30 * 864e5 ? "Give it more time at novitora.com/account/api-keys, or make a new one." : "Make a new one at novitora.com/account/api-keys."}`,
    );
  if (
    pass?.gone ||
    (pass && ended(pass.c.maker)) ||
    (pass && Date.now() > pass.until + (write && !light ? 0 : lasting(DAY)))
  )
    throw new Fail("pass_expired", "This pass has run out. Ask your server for a new one."); // for a day after its end it can still read, cancel and delete what it made
  if (c.type === "key" && !c.a.test && /^https?:/i.test(req.headers.origin || ""))
    throw new Fail(
      "key_in_browser",
      "A live key came from a web page, where every visitor can read it. Make a pass for the page: POST /v1/passes. Test keys may be used there.",
    );
  if (stopped(c.a, { by: c.sees }))
    throw new Fail(
      "account_blocked",
      c.a.stopped
        ? "This account is paused. Write to us at support@novitora.com."
        : `We have stopped "${c.name}" in all accounts. Its maker can write to us at support@novitora.com.`,
    );
  const a = c.a;
  const st = (pass || (c.type === "app" ? c : a)).stamps;
  const tick = (kind) => {
    const t = Date.now();
    const full = kind === "w" ? LIMITS.writes_per_minute : LIMITS.reads_per_minute;
    const all = pass
      ? [
          [st.r, 60],
          [(a.test ? a.stamps : a.passStamps)[kind], full],
        ]
      : c.type === "app"
        ? [
            [st[kind], full / 2],
            [a.appStamps[kind], full],
          ]
        : [[st[kind], full]];
    for (const [l, cap] of all) {
      while (l.length && l[0] < t - 60000) l.shift();
      if (l.length >= cap)
        throw new Fail(
          "rate_limited",
          `More than ${cap} requests in a minute. Wait the seconds in Retry-After, then send it again.`,
          null,
          { "Retry-After": String(Math.ceil((l[0] + 60000 - t) / 1000)) },
        );
    }
    for (const [l] of all) l.push(t);
  };
  tick(write && !light ? "w" : "r");
  const wasRepeat = () => {
    for (const l of pass ? [a.test ? a.stamps : a.passStamps] : c.type === "app" ? [st, a.appStamps] : [st]) {
      l.w.pop();
      l.r.push(Date.now());
    }
  }; // a repeated request counts as reading
  const need = (s) => {
    if (!c.scopes.includes(s))
      throw new Fail(
        "missing_scope",
        pass
          ? "A web page's pass may not do this."
          : `This needs the right "${s}", which this ${c.type} does not have. ${c.type === "app" ? "Ask for it when the person signs in again." : "Give it that right on the website, or use another key."}`,
      );
  };
  const needRead = () => {
    if (!c.scopes.includes("run")) need("read");
  }; // whoever may only run still reads what it made itself: may() knows which
  const waitS = g("wait") === null ? 0 : +g("wait");
  if (!(Number.isInteger(waitS) && waitS >= 0 && waitS <= 50))
    throw new Fail("invalid_option", '"wait" must be 0 to 50.', "wait");
  const one = (map, w) => {
    const x = a[map].get(id);
    if (!may(c, x))
      throw new Fail("not_found", `There is no ${w} "${id}". Check the id, and that this ${c.type} may see it.`);
    return x;
  };
  const theFile = () => {
    const f = one("files", "file");
    if (over(f)) throw new Fail("not_found", `${id} is gone: it was deleted, or its time is over.`);
    return f;
  };
  const mark = (x) => {
    x.gone = true;
    x.goneAt = Date.now();
    a.removed.set(x.id, { by: x.by, key: x.key, person: x.person });
  };
  const empty = (j) => {
    end(j, "canceled");
    for (const f of [...j.files.filter((f) => f.with === j.id), ...j.outputs]) {
      f.status = "deleted";
      f.bytes = null;
    }
    j.data = null;
  };
  const wipe = (j) => {
    if (!j.gone) mark(j);
    empty(j);
    a.jobs.delete(j.id);
    j.hooks = [];
    a.deliveries = a.deliveries.filter((d) => d.j !== j);
  };
  const wasMine = () => may(c, a.removed.get(id)); // deleting again answers 204, a wrong id 404
  const seen = (l) => l.filter((x) => may(c, x));
  const ik = req.headers["idempotency-key"];
  const after = (n, t) => {
    const v = g(n);
    if (v === null) return true;
    const x = Date.parse(v);
    if (Number.isNaN(x)) throw new Fail("invalid_option", `"${n}" must be a time like 2026-12-21T10:00:00Z.`, n);
    return t && (n.endsWith("after") ? Date.parse(t) >= Math.floor(x / 1000) * 1000 : Date.parse(t) < x);
  };
  const pause = (j) => String(Math.min(60, Math.max(3, Math.round((Date.now() - j.at) / 10000))));
  const soon = (j) => (FINAL.has(j.status) ? {} : { "retry-after": waitS ? "1" : pause(j) });
  const later202 = /(^|,)\s*respond-async\s*(,|;|$)/i.test(req.headers.prefer || ""); // held as long as you asked: ask again at once
  const poll = (j) => send(202, showJob(j, c), { location: `${base}/v1/jobs/${j.id}/result`, "retry-after": pause(j) });

  if (what === "account" && !id && m === "GET") {
    if (pass) need("account");
    const n = new Date();
    return send(200, {
      id: a.id,
      name: a.name,
      test: a.test,
      webhook_endpoint_id: c.endpoint,
      credits: {
        available: a.test
          ? null
          : Math.max(
              0,
              Math.min(a.credits - a.held, c.type === "app" && c.cap !== null ? c.cap - c.spent - c.held : Infinity),
            ),
        held: c.type === "app" ? c.held : a.held,
      },
      limits: c.type === "app" ? half(limitsOf(a)) : limitsOf(a),
      caller: {
        type: c.type,
        id: c.id,
        name: c.name,
        owner: c.type === "app" ? "app" : c.person ? "person" : "team",
        scopes: c.scopes,
        caps:
          c.cap === null
            ? []
            : [
                {
                  of: c.type,
                  period: "month",
                  credits: c.cap,
                  spent: c.spent + c.held,
                  resets_at: iso(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1)),
                },
              ],
        unpaid_minutes_today: Math.floor(unpaid(c)),
        unpaid_minutes_left: a.test ? null : Math.max(0, Math.ceil(minutesLeft(c))),
        expires_at: c.ends,
      },
    });
  }
  if (what === "tools" && id && !sub && m === "POST") {
    need("run");
    const t = theTool();
    if (pass && !pass.tools.includes(id))
      throw new Fail("missing_scope", `This pass may only use: ${pass.tools.join(", ")}.`);
    const P = t.body.properties;
    const b = clean(t.body, await parse(req, "too"), id, { takes: t.takes, some: t.needs_one_of });
    if (pass)
      for (const k of ["webhook_url", "reference", "flow"])
        if (k in b)
          throw new Fail("missing_scope", `A web page cannot set "${k}". Your server does, when it makes the pass.`, k);
    const [j, again] = once(
      c,
      ik,
      id,
      print(id, b, P, t.takes),
      (j, at) =>
        j.status !== "failed" && (Date.now() - at < lasting(DAY) || !(j.expires && Date.parse(j.expires) < Date.now())),
      () => start(c, id, b),
    );
    if (again) {
      wasRepeat();
      if (b.deliver_to && !FINAL.has(j.status)) j.body.deliver_to = b.deliver_to;
      onlyHttps(b.webhook_url, "webhook_url");
      if (b.webhook_url && !j.hooks.includes(b.webhook_url)) {
        if (j.hooks.length >= 10)
          throw new Fail(
            "limit_reached",
            `This job tells ${j.hooks.length} addresses already, and that is the most.`,
            "webhook_url",
          );
        j.hooks.push(b.webhook_url);
        if (FINAL.has(j.status)) say(a, j, j.event, null, b.webhook_url);
      }
      res.setHeader("idempotent-replayed", "true");
    }
    if (later202) return poll(j);
    await waitFor(j, waitS);
    return send(201, showJob(j, c), { location: `${base}/v1/jobs/${j.id}`, ...soon(j) });
  }
  if (what === "files") {
    const fileOnce = (x, make) => {
      const [f, again] = once(
        c,
        ik,
        `files/${id || ""}`,
        print("file", x),
        (f, at) => f.status !== "failed" && Date.now() - at < lasting(DAY),
        make,
      );
      if (again) {
        wasRepeat();
        res.setHeader("idempotent-replayed", "true");
      }
      return send(201, showFile(f, c), { location: `${base}/v1/files/${f.id}` });
    };
    const room = (n) => {
      const all = [...a.files.values()].filter(
        (f) => !f.made && f.status !== "deleted" && !past(f) && !(f.with && FINAL.has(a.jobs.get(f.with)?.status)),
      );
      const mine = all.filter((f) => (pass ? f.pass === c.sees : !f.pass));
      const sum = (l) => l.reduce((s, f) => s + (f.size || 0), 0);
      const most = limitsOf(a).stored_files;
      mayCome(c); // a big upload counts from its start
      if (c.type === "app") {
        const apps = all.filter((f) => f.app);
        if (apps.filter((f) => !f.with).length >= most / 2)
          throw new Fail(
            "limit_reached",
            `We already keep ${most / 2} files that apps sent. Delete some, or wait: each goes after 24 hours.`,
          );
        if (sum(apps) + n > limitsOf(a).stored_bytes / 2)
          throw new Fail(
            "limit_reached",
            "We already keep as many bytes from apps as the account allows. Delete some, or wait: each goes after 24 hours.",
          );
      }
      if (all.filter((f) => !f.with).length >= most)
        throw new Fail(
          "limit_reached",
          `We already keep ${most} files that you sent. Delete some, or wait: each goes after 24 hours.`,
        );
      if (pass && mine.length >= pass.max_jobs * pass.hold)
        throw new Fail("limit_reached", `This pass may hold ${pass.max_jobs * pass.hold} files at one time.`);
      if (pass && sum(mine) + n > limitsOf(a).stored_bytes / 25)
        throw new Fail(
          "limit_reached",
          "This pass holds as many bytes as one visitor may. Delete a file, or ask your server for a new one.",
        );
      if (
        sum(all) + n > limitsOf(a).stored_bytes ||
        (pass && sum(all.filter((f) => f.pass)) + n > limitsOf(a).stored_bytes / 5)
      )
        throw new Fail(
          "limit_reached",
          "We already keep as many bytes of your files as the account allows. Delete some, or wait: each goes after 24 hours.",
        );
    };
    if (!id && m === "POST") {
      need("run");
      const { file, ...rest } = await parse(req, "only");
      const x = clean({ properties: { name: { type: "string", maxLength: 255 } } }, rest, "POST /v1/files");
      if (!Buffer.isBuffer(file?.bytes))
        throw new Fail("missing_option", 'The form needs the file itself as "file".', "file");
      onlySamples(c, file.bytes, "file");
      return fileOnce({ ...x, file: `bytes:${sha(file.bytes)}${file.name}` }, () => {
        room(file.bytes.length);
        came(a, file.bytes.length, c);
        return addFile(c, x.name || file.name, { bytes: file.bytes, type: file.type });
      });
    }
    if (id === "import" && !sub && m === "POST") {
      need("run");
      if (pass)
        throw new Fail(
          "missing_scope",
          "A web page's pass cannot fetch links. Send the file itself, or let your server fetch it and start the job.",
        );
      const x = clean(input("ImportFileInput"), await parse(req), "POST /v1/files/import");
      onlySamples(c, x.url, "url");
      goodHeaders(x.headers, 8192);
      onlyHttps(x.url, "url");
      {
        const { headers: _, ...y } = x;
        return fileOnce({ ...y, how: "import" }, () => {
          room(0);
          const f = addFile(c, x.name || nameOf(x.url), { status: "importing" });
          fetchLink(c, f, x.url, x.headers || {}, { named: !!x.name, html: ext(x.name) === "html", word: "name" });
          return f;
        });
      }
    }
    if (id === "start-upload" && !sub && m === "POST") {
      need("run");
      const x = clean(input("StartUploadInput"), await parse(req), "POST /v1/files/start-upload");
      const most = pass?.max_file_size || limitsOf(a).max_file_size;
      if (x.size > most)
        throw new Fail(
          "file_too_large",
          `Files can be ${most} bytes at most. Send a smaller one, or split it first.`,
          "size",
        );
      const per = x.part_size || (x.size <= 90 * MB ? x.size : 50 * MB);
      const n = Math.ceil(x.size / per);
      if (n > 1000)
        throw new Fail("invalid_option", "That makes more than 1,000 parts. Use bigger parts.", "part_size");
      if (a.test && x.size > 25 * MB)
        throw new Fail("test_file_required", "No sample file is that big, and test keys take nothing else.", "size");
      return fileOnce(x, () => {
        room(x.size);
        return addFile(c, x.name, {
          status: "uploading",
          size: x.size,
          up: { parts: Array(n).fill(null), part_size: per },
        });
      });
    }
    if (id && !sub && m === "GET") {
      needRead();
      const f = theFile();
      arrived(f);
      return send(200, showFile(f, c));
    }
    if (id && !sub && m === "DELETE") {
      need("run");
      const f = one("files", "file");
      if (!f.gone) {
        mark(f);
        f.status = "deleted";
        f.bytes = null;
        for (const j of a.jobs.values())
          if (j.status === "running" && j.files.includes(f))
            end(j, "failed", err("file_not_found", "The file was deleted before the job ended.", "file"));
        pump(a);
      }
      return send(204, undefined);
    }
    if (sub === "content" && m === "GET") {
      needRead();
      const f = theFile();
      arrived(f);
      if (["uploading", "importing"].includes(f.status))
        throw new Fail(
          "file_not_uploaded",
          f.status === "uploading" ? "Its bytes have not arrived yet." : "We are still fetching it.",
          null,
          { "Retry-After": "3" },
        );
      if (!alive(f)) throw new Fail("not_found", "This file is gone.");
      if (same(f)) return;
      give(a, f.size, f, "key");
      return sendBytes(req, res, f.bytes, f.name, cat.mime[f.format] || "application/octet-stream");
    }
    if (sub === "content" && m === "PUT") {
      need("run");
      const f = theFile();
      const b = await readBody(req, 95 * MB);
      if (f.up && f.bytes?.equals(b)) return send(200, showFile(f, c));
      if (f.used || !f.up || f.status !== "uploading")
        throw new Fail("file_in_use", "The bytes of this file cannot be changed any more. Send a new file.");
      if (b.length !== f.size)
        throw new Fail("file_not_uploaded", `${f.id} should have ${f.size} bytes and ${b.length} arrived.`);
      came(a, b.length, c);
      f.up = { part_size: f.size, parts: [b] };
      arrived(f, true);
      lastByte(a, f);
      return send(200, showFile(f, c));
    }
  }
  if (what === "jobs") {
    if (!id && m === "GET") {
      needRead();
      const bareJob = (j) => ({ ...showJob(j, c), data: null });
      const states = g("status")
        ?.split(",")
        .map((s) => s.trim());
      for (const s of states || [])
        if (![...FINAL, "queued", "running", "delivering"].includes(s))
          throw new Fail("invalid_option", `There is no status "${s}".`, "status");
      if (![null, "true", "false"].includes(g("finished")))
        throw new Fail("invalid_option", '"finished" must be true or false.', "finished");
      if (g("tool") && !has(tools, g("tool")))
        throw new Fail(
          "invalid_option",
          `There is no tool "${g("tool")}".${near(g("tool"), Object.keys(tools))}`,
          "tool",
        );
      const all = seen([...a.jobs.values()]);
      // The jobs of a batch come in the order in which they were sent.
      const l = (g("batch_id") ? all : all.reverse()).filter(
        (j) =>
          (!states || states.includes(j.status)) &&
          (!g("finished") || String(FINAL.has(j.status)) === g("finished")) &&
          (!g("tool") || j.tool === g("tool")) &&
          (!g("reference") || j.reference === g("reference")) &&
          (!g("batch_id") || j.batch?.id === g("batch_id")) &&
          (!g("pass_id") || j.by === g("pass_id")) &&
          after("created_after", j.created) &&
          after("created_before", j.created) &&
          after("finished_after", j.finished) &&
          after("finished_before", j.finished),
      );
      if (g("finished_after") || g("finished_before")) {
        l.sort((x, y) => y.doneAt - x.doneAt || y.n - x.n);
        return send(
          200,
          page(l, u, bareJob, (j) => j.doneAt),
        );
      }
      return send(200, g("batch_id") ? page(l, u, bareJob, (j) => 1e12 - j.n) : page(l, u, bareJob));
    }
    if (id && !sub && m === "GET") {
      needRead();
      const j = one("jobs", "job");
      await waitFor(j, waitS);
      return send(200, showJob(j, c), soon(j));
    }
    if (sub === "outputs" && m === "GET") {
      needRead();
      return send(
        200,
        page(
          one("jobs", "job").outputs,
          u,
          (f) => showFile(f, c),
          (f) => 1e12 - f.n,
        ),
      );
    }
    if (sub === "content" && m === "GET") {
      needRead();
      const j = one("jobs", "job");
      const l = main(j);
      if (!FINAL.has(j.status))
        throw new Fail("job_not_finished", `${j.id} has not ended yet.`, null, { "Retry-After": pause(j) });
      if (!l.length)
        throw new Fail(
          "job_has_no_files",
          j.status === "succeeded" ? `${j.id} made no files.` : `${j.id} did not succeed, so there is no file.`,
        );
      if (!l.every(alive)) throw new Fail("not_found", "A part of this result is gone.");
      if (same(j)) return;
      const b = l.length === 1 ? l[0].bytes : zip(l);
      give(a, b.length, j, "key");
      return sendBytes(
        req,
        res,
        b,
        l.length === 1 ? l[0].name : `${j.stem}.zip`,
        l.length === 1 ? cat.mime[l[0].format] || "application/octet-stream" : "application/zip",
      );
    }
    if (sub === "result" && m === "GET") {
      needRead();
      const j = one("jobs", "job");
      return j.status === "succeeded"
        ? send(200, showJob(j, c))
        : FINAL.has(j.status)
          ? send(422, showJob(j, c))
          : poll(j);
    }
    if (sub === "cancel" && m === "POST") {
      need("run");
      const j = one("jobs", "job");
      end(j, "canceled");
      return send(200, showJob(j, c));
    }
    if (id && !sub && m === "DELETE") {
      need("run");
      if (wasMine() || (pass && a.jobs.get(id)?.hidden && a.jobs.get(id).by === c.sees)) return send(204, undefined);
      const j = one("jobs", "job");
      if (!pass) {
        wipe(j);
        pump(a);
        return send(204, undefined);
      }
      empty(j);
      j.hidden = true;
      c.idem.forEach((o) => {
        if (o.thing === j) o.thing = { id: j.id, gone: true, goneAt: Date.now() };
      });
      pump(a);
      return send(204, undefined);
    }
  }
  if (what === "batches") {
    if (pass) throw new Fail("missing_scope", "A web page's pass starts single jobs, and sees no batches.");
    const later = (batch) => (batch.finished ? {} : { "retry-after": waitS ? "1" : pauseOf(batch) });
    if (id && !sub && m === "POST") {
      need("run");
      theTool();
      const given = await parse(req);
      const x = readBatch(id, given);
      const [batch, again] = once(
        c,
        ik,
        `batches/${id}`,
        // Each entry counts as the same when it would alone, so a new webhook_url or a freshly signed link is no other request.
        print("batch", {
          ...x.about,
          entries: x.entries.map((entry) => print(id, entry, tools[id].body.properties, tools[id].takes)),
        }),
        // When nothing in it succeeded, its key is free again, as that of a failed job.
        (b, at) =>
          !(b.status === "finished" && b.jobs.every((j) => j.status !== "succeeded")) &&
          (Date.now() - at < lasting(DAY) || !(b.expires && Date.parse(b.expires) < Date.now())),
        () => startBatch(c, id, x),
      );
      if (again) {
        wasRepeat();
        res.setHeader("idempotent-replayed", "true");
        const address = x.about.webhook_url;
        if (batch.hooks.length < 10 && address && !batch.hooks.includes(address)) {
          onlyHttps(address, "webhook_url");
          batch.hooks.push(address);
          if (batch.finished) say(c.a, batch, batch.event, null, address);
        }
      }
      await waitForBatch(batch, waitS);
      return send(201, showBatch(batch, c), { location: `${base}/v1/batches/${batch.id}`, ...later(batch) });
    }
    if (!id && m === "GET") {
      needRead();
      const states = g("status")
        ?.split(",")
        .map((s) => s.trim());
      for (const s of states || [])
        if (!["queued", "running", "finished", "canceled"].includes(s))
          throw new Fail("invalid_option", `There is no status "${s}".`, "status");
      if (![null, "true", "false"].includes(g("finished")))
        throw new Fail("invalid_option", '"finished" must be true or false.', "finished");
      if (g("tool") && !has(tools, g("tool")))
        throw new Fail(
          "invalid_option",
          `There is no tool "${g("tool")}".${near(g("tool"), Object.keys(tools))}`,
          "tool",
        );
      const l = seen([...a.batches.values()])
        .reverse()
        .filter(
          (b) =>
            (!states || states.includes(b.status)) &&
            (!g("finished") || String(!!b.finished) === g("finished")) &&
            (!g("tool") || b.tool === g("tool")) &&
            (!g("reference") || b.reference === g("reference")) &&
            after("created_after", b.created) &&
            after("created_before", b.created) &&
            after("finished_after", b.finished) &&
            after("finished_before", b.finished),
        );
      const show = (b) => showBatch(b, c, true);
      if (g("finished_after") || g("finished_before")) {
        l.sort((x, y) => y.doneAt - x.doneAt || y.n - x.n);
        return send(
          200,
          page(l, u, show, (b) => b.doneAt),
        );
      }
      return send(200, page(l, u, show));
    }
    if (id && !sub && m === "GET") {
      needRead();
      const batch = one("batches", "batch");
      await waitForBatch(batch, waitS);
      return send(200, showBatch(batch, c), later(batch));
    }
    if (sub === "content" && m === "GET") {
      needRead();
      const batch = one("batches", "batch");
      if (!batch.finished)
        throw new Fail("batch_not_finished", `${batch.id} has not ended yet.`, null, { "Retry-After": pauseOf(batch) });
      const files = isZipHere(batch);
      if (!files)
        throw new Fail(
          "batch_has_no_download",
          `${batch.id} has no ZIP. Take its results from its jobs: GET /v1/jobs?batch_id=${batch.id}.`,
        );
      if (same(batch)) return;
      const bytes = zip(files);
      give(a, bytes.length, batch, "key");
      return sendBytes(req, res, bytes, `${batch.tool}.zip`, "application/zip");
    }
    if (sub === "cancel" && m === "POST") {
      need("run");
      const batch = one("batches", "batch");
      cancelBatch(batch);
      return send(200, showBatch(batch, c));
    }
    if (id && !sub && m === "DELETE") {
      need("run");
      if (wasMine()) return send(204, undefined);
      const batch = one("batches", "batch");
      mark(batch);
      cancelBatch(batch);
      for (const j of batch.jobs) if (a.jobs.has(j.id)) wipe(j);
      a.batches.delete(id);
      batch.hooks = [];
      a.deliveries = a.deliveries.filter((d) => d.j !== batch);
      pump(a);
      return send(204, undefined);
    }
  }
  if (what === "fonts") {
    if (pass || a.test || c.person || c.type === "app")
      throw new Fail("missing_scope", "The fonts of a team need a live key of the team, which an administrator makes.");
    if (id && !sub && m === "DELETE" && wasMine()) return send(204, undefined);
    if (!id && m === "POST") {
      need("run");
      const x = clean(input("FontInput"), await parse(req, "too"), "POST /v1/fonts", { takes: new Set(["file"]) });
      const [font, again] = once(
        c,
        ik,
        "fonts",
        print("font", x, null, new Set(["file"])),
        (f, at) => f.status !== "refused" && Date.now() - at < lasting(DAY),
        () => addFont(c, x),
      );
      if (again) {
        wasRepeat();
        res.setHeader("idempotent-replayed", "true");
      }
      return send(201, showFont(font), { location: `${base}/v1/fonts/${font.id}` });
    }
    needRead();
    if (!id && m === "GET") return send(200, page([...a.fonts.values()].reverse(), u, showFont));
    const font = a.fonts.get(id);
    if (id && !font) throw new Fail("not_found", `There is no font "${id}".`);
    if (id && !sub && m === "GET") return send(200, showFont(font));
    if (id && !sub && m === "DELETE") {
      need("run");
      mark(font);
      a.fonts.delete(id);
      return send(204, undefined);
    }
  }
  if (what === "webhook-secret" && !id && m === "GET") {
    need("read");
    need("webhooks");
    return send(200, { secret: c.secret, endpoint_id: c.endpoint, public_keys: PUBLIC_KEYS });
  }
  if (what === "webhooks") {
    // a webhook tells everything about a job, so it takes the right to read them
    need("read");
    need("webhooks");
    if (!id && m === "GET")
      return send(
        200,
        page(seen([...a.hooks.values()]).reverse(), u, (h) => showHook(h)),
      );
    const roomForOne = () => {
      const on = [...a.hooks.values()].filter((h) => h.enabled);
      const most = limitsOf(a).webhooks;
      const apps = on.filter((h) => h.app).length;
      if (on.length >= most || (c.type === "app" && apps >= most / 2))
        throw new Fail(
          "limit_reached",
          `You have ${on.length >= most ? most : `${most / 2} of apps`} webhooks already. Delete one, or switch one off.`,
        );
    };
    if (!id && m === "POST") {
      const x = hookInput("WebhookInput", await parse(req), "POST /v1/webhooks");
      apart(x.auth || { type: "none" }, x.headers || {});
      const [h, again] = once(
        c,
        ik,
        "webhooks",
        print("hook", x),
        (_h, at) => Date.now() - at < lasting(DAY),
        () => {
          if (x.enabled !== false) roomForOne();
          const h = {
            n: nextNumber(),
            id: newId("wh"),
            ...marks(c),
            url: x.url,
            events: x.events || JOB_EVENTS,
            tools: x.tools?.length ? x.tools : null,
            auth: x.auth || { type: "none" },
            headers: x.headers || {},
            setter: { type: c.type, id: c.id, name: c.name },
            enabled: x.enabled ?? true,
            why: x.enabled === false ? "by_you" : null,
            secret: newSecret(),
            olds: [],
            created: now(),
          };
          startCounting(h);
          a.hooks.set(h.id, h);
          return h;
        },
      );
      if (again) {
        wasRepeat();
        res.setHeader("idempotent-replayed", "true");
      }
      return send(201, showHook(h, !h.turned), { location: `${base}/v1/webhooks/${h.id}` });
    }
    if (id && !sub && m === "DELETE") {
      if (!wasMine()) {
        const h = one("hooks", "webhook");
        mark(h);
        a.hooks.delete(id);
        stopTries(a, h, "The webhook was removed.");
      }
      return send(204, undefined);
    }
    if (id && m !== "DELETE") {
      const h = one("hooks", "webhook");
      if (!sub && m === "GET") return send(200, showHook(h));
      if (!sub && m === "PATCH") {
        const x = hookInput("WebhookUpdate", await parse(req), "PATCH /v1/webhooks", { keepEmpty: true });
        const moved = x.url && x.url !== h.url;
        const on = x.enabled === true && !h.enabled;
        if (on && FOR_GOOD[h.why])
          throw new Fail(
            "webhook_disabled",
            `${FOR_GOOD[h.why]}, so it stays off. Make a new one with a team key: it tells about every job of the team.`,
          );
        // nothing secret goes to a new address by itself, and nothing disappears without a word: say what the new address gets
        if (moved && h.auth.type !== "none" && !x.auth)
          throw new Fail(
            "missing_option",
            'This webhook signs in at its old address. Send "auth" for the new one, or {"type": "none"}.',
            "auth",
          );
        if (moved && Object.keys(h.headers).length && !x.headers)
          throw new Fail(
            "missing_option",
            'This webhook sends headers to its old address. Send "headers" for the new one, or {}.',
            "headers",
          );
        const auth = x.auth || h.auth;
        const headers = x.headers || h.headers;
        apart(auth, headers);
        if (on) roomForOne();
        if (moved || on) h.setter = { type: c.type, id: c.id, name: c.name };
        if (x.auth) {
          h.token = h.fetching = null;
          delete h.idInBody;
        }
        if (x.tools && !x.tools.length) x.tools = null;
        Object.assign(h, x, { auth, headers });
        if (on) h.why = null;
        if (moved || on || x.auth || x.headers) startCounting(h);
        if (x.enabled === false) off(a, h, "by_you");
        if ("events" in x || "tools" in x)
          stopTries(a, h, "The webhook no longer asks for this.", (d) => !fitting(h, d.event.type, d.j.tool));
        return send(200, showHook(h));
      }
      if (sub === "rotate-secret" && m === "POST") {
        const x = clean(input("RotateSecretInput"), await parse(req), "rotate-secret");
        const keep = x.keep_old_seconds ?? DAY;
        h.olds = keep
          ? [
              { secret: h.secret, until: Date.now() + lasting(keep) },
              ...h.olds.filter((o) => o.until > Date.now()),
            ].slice(0, 5)
          : [];
        h.secret = newSecret();
        h.turned = true;
        return send(200, showHook(h, true));
      }
      if (sub === "test" && m === "POST") {
        // also while it is off or rests, with a fresh token, and it changes nothing about the webhook
        if (stopped(a, h))
          throw new Fail(
            "webhook_disabled",
            "We have stopped the app that this webhook belongs to, so nothing of it is called.",
          );
        a.tests = (a.tests || []).filter((t) => t > Date.now() - 60000);
        if (a.tests.length >= 10)
          throw new Fail("rate_limited", "More than 10 sample events in a minute.", null, {
            "Retry-After": String(Math.max(1, Math.ceil((a.tests[0] + 60000 - Date.now()) / 1000))),
          });
        a.tests.push(Date.now());
        const ex =
          spec.paths["/v1/webhooks"].post.callbacks.webhookEvent["{$request.body#/url}"].post.requestBody.content[
            "application/json"
          ].examples.finished.value.data;
        const link = `${base}/_sample/invoice.pdf`;
        const soon = later(DAY);
        const d = {
          n: nextNumber(),
          id: newId("dlv"),
          event: { id: newId("evt"), type: "webhook.test", timestamp: now() },
          sample: {
            ...ex,
            test: true,
            outputs: ex.outputs.map((f) => ({ ...f, url: link, expires_at: soon })),
            download_url: link,
            expires_at: soon,
          },
          hook: h,
          url: h.url,
          status: "pending",
          attempts: [],
          tries: 0,
          next: null,
          created: now(),
        };
        a.deliveries.unshift(d);
        await turn(new URL(h.url).host);
        const { seen } = await callOnce(d, true);
        d.attempts.unshift(seen);
        d.status = seen.http_status >= 200 && seen.http_status < 300 ? "delivered" : "failed";
        return send(200, showDelivery(d));
      }
    }
  }
  if (what === "deliveries") {
    need("read");
    need("webhooks");
    const mine = a.deliveries.filter((d) => may(c, d.hook || d.j));
    if (!id && m === "GET") {
      if (g("status") && !["pending", "delivered", "failed"].includes(g("status")))
        throw new Fail("invalid_option", `There is no status "${g("status")}".`, "status");
      return send(
        200,
        page(
          mine.filter(
            (d) =>
              (!g("status") || d.status === g("status")) &&
              (!g("job_id") || showDelivery(d).job_id === g("job_id")) &&
              (!g("batch_id") || showDelivery(d).batch_id === g("batch_id")) &&
              (!g("webhook_id") || d.hook?.id === g("webhook_id")) &&
              after("created_after", d.created),
          ),
          u,
          showDelivery,
        ),
      );
    }
    const d = id && mine.find((d) => d.id === id);
    if (id && !d) throw new Fail("not_found", `There is no delivery "${id}".`);
    if (id && !sub && m === "GET") return send(200, showDelivery(d));
    if (sub === "resend" && m === "POST") {
      if (d.sample || d.j.gone || (d.hook && !a.hooks.has(d.hook.id)))
        throw new Fail(
          "not_found",
          "The job or the webhook of this delivery is gone, so there is nothing to send again.",
        );
      if (stopped(a, d.hook || d.j))
        throw new Fail(
          "webhook_disabled",
          "We have stopped the app that this delivery belongs to, so nothing of it is called.",
        );
      if (d.hook && !d.hook.enabled)
        throw new Fail(
          "webhook_disabled",
          "The webhook of this delivery is switched off. Switch it on, then send again.",
        );
      if (!d.hook && d.j.keyOff)
        throw new Fail(
          "webhook_disabled",
          "The key that started this job is switched off or was changed, so we no longer call the address it named.",
        );
      const lately = (a.resent = a.resent.filter((t) => t > Date.now() - 60000));
      const most = a.test ? 10 : 60;
      if (lately.length >= most)
        throw new Fail("rate_limited", `More than ${most} deliveries were sent again in a minute.`, null, {
          "Retry-After": String(Math.ceil((lately[0] + 60000 - Date.now()) / 1000)),
        });
      d.again = (d.again || []).filter((t) => t > Date.now() - 60000);
      if (d.again.length >= 5)
        throw new Fail("rate_limited", "This delivery was sent again 5 times in a minute.", null, {
          "Retry-After": String(Math.ceil((d.again[0] + 60000 - Date.now()) / 1000)),
        });
      d.again.push(Date.now());
      lately.push(Date.now());
      clearTimeout(d.timer);
      d.ended = d.status !== "pending";
      d.turn++;
      d.byHand = true;
      d.why = null;
      d.status = "pending";
      d.next = now();
      attempt(a, d);
      return send(202, showDelivery(d));
    }
  }
  if (what === "passes" && id && !sub && m === "DELETE") {
    if (pass || c.type === "app") throw new Fail("missing_scope", "Only an API key can end a pass.");
    need("run");
    const w = [...passes.values()].find((w) => w.c.id === id && w.c.a === a && may(c, w));
    if (!w) throw new Fail("not_found", `There is no pass "${id}".`);
    w.gone = true;
    return send(204, undefined);
  }
  if (what === "passes" && !id && m === "POST") {
    if (pass || c.type === "app") throw new Fail("missing_scope", "Only an API key can make a pass.");
    need("run");
    const x = clean(input("PassInput"), await parse(req), "POST /v1/passes");
    for (const n of x.tools)
      if (!has(tools, n))
        throw new Fail("invalid_option", `There is no tool "${n}".${near(n, Object.keys(tools))}`, "tools");
    const linkOnly = x.tools.find((n) => !tools[n].takes.size);
    if (linkOnly)
      throw new Fail(
        "invalid_option",
        `A pass sends files, never links, and "${linkOnly}" takes nothing but a link. Start it from your own server.`,
        "tools",
      );
    const least = Math.min(...x.tools.map((n) => tools[n].price.credits));
    if (x.max_credits < least)
      throw new Fail(
        "invalid_option",
        `Each of these tools starts at ${credits(least)} or more, so "max_credits" cannot be ${x.max_credits}.`,
        "max_credits",
      );
    const most = limitsOf(a).passes;
    if ([...passes.values()].filter((w) => w.c.a === a && !w.gone && Date.now() < w.until).length >= most)
      throw new Fail("limit_reached", `${most} passes of yours are running already. End one, or give them less time.`);
    const token = `nvt_tmp_eu_${crypto.randomBytes(20).toString("hex")}`;
    const tid = newId("pass");
    const secs = x.expires_in || 3600;
    const w = {
      ...marks(c),
      tools: x.tools,
      max_jobs: x.max_jobs || 1,
      max_credits: x.max_credits,
      max_file_size: x.max_file_size || 25 * MB,
      reference: x.reference ?? null,
      spent: 0,
      held: 0,
      open: 0,
      done: 0,
      tries: 0,
      sent: 0,
      came: 0,
      hold: Math.max(10, ...x.tools.map((n) => tools[n].max_files)),
      send: Math.max(50, ...x.tools.map((n) => 2 * tools[n].max_files)),
      burnt: 0,
      down: 0,
      until: Date.now() + lasting(secs),
      stamps: { r: [] },
    };
    w.c = { ...c, type: "pass", id: tid, sees: tid, pass: w, maker: c, scopes: ["read", "run"], idem: new Map() };
    passes.set(token, w);
    return send(201, {
      id: tid,
      token,
      tools: w.tools,
      max_jobs: w.max_jobs,
      max_credits: w.max_credits,
      max_file_size: w.max_file_size,
      reference: w.reference,
      expires_at: later(secs),
    });
  }
  nothing();
}
