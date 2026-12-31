// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import crypto from "node:crypto";
import { marks, may, passes, today, worlds } from "./accounts.mjs";
import {
  base,
  DAY,
  FINAL,
  fmt,
  iso,
  later,
  limitsOf,
  MB,
  newId,
  nextNumber,
  now,
  SPEED,
  sha,
  sleep,
} from "./basics.mjs";
import { callOut, isOnThisMachine } from "./call-out.mjs";
import { cat } from "./catalogue.mjs";
import { err, Fail } from "./errors.mjs";
import { depth, main, midnight, pump, rootOf } from "./jobs.mjs";
import { ways } from "./ways.mjs";
import { onlyHttps, turn } from "./webhooks.mjs";

export const known = (f) => (f && f in cat.mime ? f : null);
export const ext = (n) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(n || "");
  return m ? known(fmt(m[1])) : null;
};
export const cut = (s, n) => {
  while (Buffer.byteLength(s) > n) s = s.slice(0, -1);
  return s;
};
export function plainName(n) {
  // safe to save as it is, on any system
  n =
    String(n || "")
      .normalize("NFC")
      .split(/[/\\]/)
      .pop()
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
      .replace(/[<>:"|?*]/g, "_")
      .replace(/^[-.\s]+/, "")
      .replace(/[.\s]+$/, "") || "file";
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = `_${n}`;
  const e = /\.[a-z0-9]{1,8}$/i.exec(n)?.[0] || "";
  return cut(n.slice(0, n.length - e.length), 255 - e.length) + e;
}
export const BY_TYPE = {};
for (const f of [
  "txt",
  "pdf",
  "jpg",
  "png",
  "docx",
  "mp4",
  "mp3",
  "m4a",
  "html",
  "csv",
  "zip",
  ...Object.keys(cat.mime),
])
  BY_TYPE[cat.mime[f]] ??= f;
delete BY_TYPE["application/octet-stream"];
export const PLAIN = ["txt", "csv", "md", "html", "json", "xml", "yaml", "toml", "tex", "rst", "svg", "eml"]; // plain text: only the name, or "from_format", tells these apart
export const CAN_BE = { pdf: ["pdf", "ai", "pdfa"], html: ["html"] }; // an ending the bytes agree with
export function kindOf(b, name, type) {
  // the name's ending when the content can be that, otherwise the content, then what the other server said
  const h = b
    .subarray(0, 512)
    .toString("latin1")
    .replace(/^\u00ef\u00bb\u00bf/, "")
    .trimStart();
  if (h.startsWith("%PDF")) return CAN_BE.pdf.includes(ext(name)) ? ext(name) : "pdf";
  if (h.startsWith("\u0089PNG")) return "png";
  if (h.startsWith("\u00ff\u00d8\u00ff")) return "jpg";
  if (h.startsWith("GIF8")) return "gif";
  if (/^RIFF....WEBP/s.test(h)) return "webp";
  if (/^(<!--[\s\S]*?-->\s*)*(<!doctype html|<html)/i.test(h)) return "html";
  const said = BY_TYPE[(type || "").split(";")[0].trim()];
  if (said === "html" && h && !h.includes("\0") && !h.startsWith("PK")) return "html"; // the other server calls it a page, and nothing in it says otherwise
  return ext(name) || said || (h.startsWith("PK") ? "zip" : null);
}
export const withEnding = (n, f) => (!f || ext(n) ? n : `${n.replace(/\.(aspx?|ashx|php|jsp|do|cgi)$/i, "")}.${f}`);
export function addFile(c, name, more = {}) {
  const f = {
    n: nextNumber(),
    id: newId("file"),
    ...marks(c),
    links: c.links,
    name: plainName(name),
    format: null,
    bytes: null,
    size: null,
    status: "ready",
    label: null,
    page: null,
    made: false,
    with: null,
    used: false,
    pass: null,
    token: crypto.randomBytes(16).toString("hex"),
    up: null,
    error: null,
    created: now(),
    expires: later(DAY),
    ...more,
  };
  if (c.pass && !f.made) {
    if (c.pass.sent >= c.pass.max_jobs * c.pass.send)
      throw new Fail(
        "limit_reached",
        `This pass has sent ${c.pass.sent} files, and that is all it may. Ask your server for a new one.`,
      );
    c.pass.sent++;
    f.pass = c.sees;
  } // deleted ones count too
  if (f.bytes) {
    if (!f.bytes.length) throw new Fail("file_empty", "The file has no content.", "file");
    if (c.pass && !f.made && f.bytes.length > c.pass.max_file_size)
      throw new Fail("file_too_large", `This pass takes files up to ${c.pass.max_file_size} bytes.`, "file");
    if (!f.made && f.bytes.length > limitsOf(c.a).max_file_size)
      throw new Fail("file_too_large", `Files can be ${limitsOf(c.a).max_file_size} bytes at most.`, "file");
    f.size = f.bytes.length;
    f.format ??= kindOf(f.bytes, f.name, more.type);
    f.name = withEnding(f.name, f.format);
  }
  c.a.files.set(f.id, f);
  return f;
}
export const past = (f) => Date.parse(f.expires) <= Date.now();
export const needed = (f) =>
  worlds.some((w) =>
    [...w.jobs.values()].some((j) => !FINAL.has(j.status) && j.sources.some((x) => x === f || x.outputs?.includes(f))),
  );
/** A job that waits keeps what it reads, for a week at most. */
const endOf = (f) => (needed(f) ? iso(Date.parse(f.created) + (7 * DAY * 1000) / SPEED) : f.expires);
export const over = (f) => f.status === "deleted" || (past(f) && Date.parse(endOf(f)) <= Date.now());
export const alive = (f) => f.status === "ready" && !over(f);
export const link = (f, c) =>
  f.made && f.links && c?.links !== false && alive(f)
    ? `${base}/_files/${f.token}/${encodeURIComponent(cut(f.name.replace(/\.[^.]*$/, ""), 40) + (/\.[^.]*$/.exec(f.name)?.[0] || ""))}`
    : null;
export const hour = () => Math.floor(Date.now() / 1000) + 3600; // how long the addresses for the bytes last
/** Beyond this a file that comes in parts is only counted and hashed, so that a big one needs no memory. */
const KEPT_WHOLE = 32 * MB;
export const takePart = (f, i, bytes) => {
  const { up } = f;
  if (i < up.next) return; // hashed already: the answer to it was lost, and it came again
  up.parts[i] = bytes;
  up.sums ??= [];
  up.sums[i] = sha(bytes);
  if (f.size <= KEPT_WHOLE) return;
  up.hash ??= crypto.createHash("sha256");
  up.next ??= 0;
  // In their order: a part that came too early waits for those before it.
  for (; Buffer.isBuffer(up.parts[up.next]); up.next++) {
    const part = up.parts[up.next];
    up.hash.update(part);
    if (up.next === 0) f.head = Buffer.from(part.subarray(0, 65536));
    up.parts[up.next] = { length: part.length };
  }
};
export const missing = (f) => f.up.parts.flatMap((p, i) => (p ? [] : [i + 1]));
/** The SHA-256 of a file that came in one piece, or of the checksums of its parts in their order. */
export const checksums = (f) => {
  if (f.status !== "ready") return { sha256: null, sha256_parts: null };
  if (f.up?.sums.length > 1) return { sha256: null, sha256_parts: sha(Buffer.from(f.up.sums.join(""), "hex")) };
  f.sum ??= f.up?.sums[0] ?? (f.bytes ? sha(f.bytes) : null);
  return { sha256: f.sum, sha256_parts: null };
};
/** Refuses bytes that are not those whose SHA-256 the caller named (`Content-Digest`, RFC 9530). */
export const checkDigest = ({ "content-digest": said }, bytes, what) => {
  const [, digest] = /^\s*sha-256=:([A-Za-z0-9+/]{43}=):\s*$/.exec(said ?? "") ?? [];
  if (!digest || digest === Buffer.from(sha(bytes), "hex").toString("base64")) return;
  const fail = new Fail(
    "file_not_uploaded",
    `${what} arrived with other bytes than its Content-Digest says. Send the same bytes again.`,
  );
  fail.body.retryable = true;
  throw fail;
};
export const partSize = (f, i) => Math.min(f.up.part_size, f.size - i * f.up.part_size);
export const showFile = (f, c) => ({
  id: f.id,
  name: f.name,
  content_type: cat.mime[f.format ?? ext(f.name)] ?? null,
  size: f.size,
  ...checksums(f),
  status: f.status === "ready" && over(f) ? "deleted" : f.status,
  label: f.label,
  page: f.page,
  url: link(f, c),
  upload:
    f.status === "uploading" && c?.scopes.includes("run")
      ? {
          method: "PUT",
          headers: {},
          parts: f.up.parts.map((p, i) => ({
            number: i + 1,
            offset: i * f.up.part_size,
            size: partSize(f, i),
            url: `${base}/_upload/${f.token}-${hour()}/${i + 1}`,
            received: !!p,
          })),
          expires_at: iso(hour() * 1000),
        }
      : null,
  error: f.error,
  created_at: f.created,
  expires_at: endOf(f),
});
export function arrived(f, strict, place = "file") {
  // are all bytes here, and as many as you said?
  if (!f.up || f.status !== "uploading") return true;
  const gaps = missing(f);
  const got = f.up.parts.reduce((n, p) => n + (p?.length || 0), 0);
  if (gaps.length || got !== f.size) {
    if (!strict) return false;
    throw new Fail(
      "file_not_uploaded",
      gaps.length
        ? f.up.parts.length === 1
          ? `The bytes of ${f.id} have not arrived. PUT them to its upload address first.`
          : `${f.id} still misses part ${gaps.slice(0, 10).join(", ")}${gaps.length > 10 ? " and more" : ""}.`
        : `${f.id} should have ${f.size} bytes and ${got} arrived. Send them again.`,
      place,
    );
  }
  if (f.up.hash) {
    f.bytes = f.head;
    f.sha256 = f.up.hash.digest("hex");
  } else f.bytes = Buffer.concat(f.up.parts);
  f.up.parts = f.up.parts.map(({ length }) => ({ length }));
  f.status = "ready";
  f.format = kindOf(f.bytes, f.name);
  f.name = withEnding(f.name, f.format);
  return true;
}
/** Our samples are known by their bytes, whatever name they come with. */
const SAMPLE_BYTES = new Set(Object.values(cat.samples).filter(Boolean));
const isSampleLink = (link) => {
  const [, name] = /^https:\/\/novitora\.com\/samples\/([^/?#]+)(?:[?#]|$)/.exec(link) ?? [];
  return Object.hasOwn(cat.samples, name ?? "");
};
export const isSample = (v) =>
  typeof v === "string" ? isSampleLink(v) : v.subarray(0, 12).toString() === "sample file " || SAMPLE_BYTES.has(sha(v));
/** What stands behind these is made here, whatever its name, so nothing has to be fetched. */
const isMadeHere = (link) => /^https:\/\/(example\.com|novitora\.com\/samples)\//.test(link);
export const onlySamples = (c, v, p) => {
  if (c.a.test && !isSample(v))
    throw new Fail(
      "test_file_required",
      `Test keys take our sample files, and what their own jobs made. By link, or by sending the same bytes: ${["invoice.docx", "budget.xlsx", "slides.pptx"].map((name) => `https://novitora.com/samples/${name}`).join(", ")}, and more at https://novitora.com/samples/. For your own files use a live key: a new account has 250 free credits.`,
      p,
    );
};
export const lastByte = (w, f) => {
  if (w.test && f.status === "ready" && !isSample(f.bytes)) {
    try {
      onlySamples({ a: w }, f.bytes, "file");
    } catch (e) {
      f.status = "failed";
      f.bytes = null;
      f.error = err("test_file_required", e.message, "file");
      throw e;
    }
  }
}; // anything but one of our samples: nothing of it stays, and its repeat key is free again
export const acts = (f) =>
  `${ways.isLedByNames || f.isOurs ? f.name : ""}${cat.samplePages[f.isOurs && f.name] ?? ""} ${/novitora-test: ([^\r\n]*)/.exec(f.bytes?.subarray(0, 300).toString("latin1") || "")?.[1] || ""}`;
export const nameOf = (u) => {
  try {
    return decodeURIComponent(new URL(u).pathname.split("/").filter(Boolean).pop() ?? "");
  } catch {
    return "";
  }
};

export async function fetchLink(c, f, url, headers, o) {
  const full = () => {
    if (dayFull(c))
      throw err(
        "upload_limit_reached",
        "As much came in today as one day allows, and we had not fetched this link yet. Start it again after midnight UTC.",
        "file",
      );
  };
  try {
    full();
    if (isMadeHere(url) || (!ways.refusesLinks && !isOnThisMachine(new URL(url)))) {
      await sleep(300 / SPEED);
      const n = nameOf(url);
      f.isOurs = /^https:\/\/novitora\.com\/samples\//.test(url);
      const w = ways.isLedByNames || f.isOurs ? n : "";
      if (/missing/.test(w)) throw err("file_unreachable", "The link answered 404: there is nothing there.", "file");
      if (/private/.test(w) && !Object.keys(headers).length)
        throw err(
          "file_access_denied",
          "The link answered 401: it wants a sign-in. Send the file, or fetch it with POST /v1/files/import and headers.",
          "file",
        );
      if (/timeout/.test(w)) throw err("file_unreachable", "The other server did not answer in time.", "file", true);
      if (/page\.html/.test(n) && !o.html)
        throw err(
          "file_is_web_page",
          "The link opened a web page, not a file. Use a direct download link, or upload the file. A page you really want: " +
            (o.word
              ? "give it a name that ends in .html."
              : "send from_format = html to convert, or use capture-webpage."),
          "file",
        );
      if (/refused/.test(w))
        throw err("content_refused", "We cannot work on this file. The law, safety or our rules forbid it.", "file");
      f.bytes = Buffer.from(/empty/.test(w) ? "" : `sample file ${n}`);
      f.format = /page\.html/.test(n) ? "html" : known(ext(f.name)) || ext(n);
    } else {
      let at = new URL(url);
      let r;
      const own = at.origin === new URL(base).origin && /^\/_files\/([0-9a-f]+)\//.exec(at.pathname)?.[1];
      const ours = own && worlds.flatMap((w) => [...w.files.values()]).find((x) => x.token === own);
      if (own) {
        if (!ours || !alive(ours)) throw err("file_unreachable", "This link of ours has run out.", "file");
        f.bytes = ours.bytes;
        f.format = ours.format;
        if (!o.named) f.name = ours.name;
      } else {
        const stop = new AbortController();
        const end = setTimeout(() => stop.abort(), 600000);
        let quiet = setTimeout(() => stop.abort(), 30000);
        const ping = () => {
          clearTimeout(quiet);
          quiet = setTimeout(() => stop.abort(), 30000);
        };
        try {
          for (let hops = 0; ; ) {
            if (!isOnThisMachine(at))
              throw err("file_unreachable", "The link leads to an address that is not public.", "file");
            await turn(at.host);
            r = await callOut(at, {
              headers: { "user-agent": "Novitora-Import/1", "accept-encoding": "identity", ...headers },
              signal: stop.signal,
            });
            ping();
            if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.get("location")) {
              if (++hops > 5) throw err("file_unreachable", "The link was sent on more than five times.", "file");
              if (!URL.canParse(r.headers.get("location"), at))
                throw err("file_unreachable", "The link was sent on, but to no address.", "file");
              const to = new URL(r.headers.get("location"), at);
              if (to.protocol !== "https:" && !isOnThisMachine(to))
                throw err(
                  "file_unreachable",
                  "The link was sent on to an address that does not start with https://.",
                  "file",
                );
              if (to.username || to.password)
                throw err(
                  "file_unreachable",
                  "The link was sent on to an address with a name and password in it.",
                  "file",
                );
              if (to.origin !== at.origin) headers = {};
              at = to;
              continue;
            }
            break;
          }
          if (r.status === 401 || r.status === 403)
            throw err(
              "file_access_denied",
              `The link answered ${r.status}: it wants a sign-in. Send the file, or fetch it with POST /v1/files/import and headers.`,
              "file",
            );
          if (!r.ok || r.status === 202)
            throw err(
              "file_unreachable",
              r.status === 202 ? "The link answered 202: the file is not ready yet." : `The link answered ${r.status}.`,
              "file",
              r.status === 202 || r.status === 408 || r.status === 429 || r.status >= 500,
            );
          full();
          if (!/^(|identity|gzip|x-gzip|deflate|br|zstd)$/i.test(r.headers.get("content-encoding") ?? ""))
            throw err("file_unreachable", "The other server packed the file in a way that we cannot open.", "file");
          if (!r.body || r.status === 204) throw err("file_empty", "The link answered, but with no content.", "file");
          const parts = [];
          let n = 0;
          const most = c.pass?.max_file_size || limitsOf(c.a).max_file_size;
          for await (const p of r.body) {
            ping();
            n += p.length;
            came(c.a, p.length, c);
            if (n > most) throw err("file_too_large", `The file is bigger than ${most} bytes.`, "file");
            parts.push(p);
          }
          f.bytes = Buffer.concat(parts);
          const cd = r.headers.get("content-disposition") || "";
          const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
          let said = /filename="?([^";]+)/i.exec(cd)?.[1] || "";
          if (star)
            try {
              said = decodeURIComponent(star);
            } catch {
              /* the plain one will do */
            }
          // A link that says no kind of file leads to an address that does.
          const byLink = [url, at].map(nameOf).find(ext) ?? nameOf(at);
          if (!o.named) f.name = plainName(said || byLink);
          f.format = kindOf(f.bytes, f.name, r.headers.get("content-type"));
          if (f.format === "html" && !o.html && ![said, nameOf(url)].some((n) => ext(n) === "html")) {
            f.format = null;
            throw err(
              "file_is_web_page",
              "The link opened a web page, not a file. Use a direct download link, or upload the file. A page you really want: " +
                (o.word
                  ? "give it a name that ends in .html."
                  : "send from_format = html to convert, or use capture-webpage."),
              "file",
            );
          }
          f.name = withEnding(f.name, f.format);
        } finally {
          clearTimeout(end);
          clearTimeout(quiet);
        }
      }
    }
    if (!f.bytes.length) throw err("file_empty", "The file has no content.", "file");
    if (f.status === "importing") {
      f.size = f.bytes.length;
      f.status = "ready";
    }
  } catch (e) {
    if (f.status === "importing") {
      f.bytes = null;
      f.status = "failed";
      const cannotUnpack = /^Z_|incorrect header/.test(e.cause?.code ?? e.message);
      const brokeOff = e.message === "terminated" || e.cause?.code === "UND_ERR_SOCKET";
      if (e.docs_url) e.param = null; // the file has no fields
      f.error = e.docs_url
        ? e
        : err(
            "file_unreachable",
            cannotUnpack
              ? "The other server packed the file in a way that we cannot open."
              : brokeOff
                ? "The connection broke off before all of it was here."
                : "The other server did not answer in time.",
            "file",
            !cannotUnpack,
          );
    }
  }
  pump(c.a);
}
// What comes in is counted when it arrives, by day. A repeat of something that is here already never asks
export const upToday = (a) => (a.up.day === today() ? a.up : (a.up = { day: today(), bytes: 0, passes: 0, apps: 0 }));
export const dayFull = (c) => {
  const u = upToday(c.a);
  const most = limitsOf(c.a).uploaded_bytes_per_day;
  return u.bytes >= most || (c.type === "app" && u.apps >= most / 2) || (!!c.pass && u.passes >= most / 5);
}; // asked when something is sent, and again before a link that waited is fetched
export function mayCome(c) {
  const u = upToday(c.a);
  const most = limitsOf(c.a).uploaded_bytes_per_day;
  const app = c.type === "app" && u.apps >= most / 2;
  if (c.pass?.came >= most / 25)
    throw new Fail(
      "limit_reached",
      "This pass has sent as many bytes as one visitor may. Ask your server for a new one.",
    );
  if (dayFull(c))
    throw new Fail(
      "upload_limit_reached",
      c.pass && u.bytes < most
        ? "The visitors of this page sent too much today. Go on after midnight UTC."
        : `${Math.round((app ? most / 2 : most) / MB)} MB came in today${app ? " from apps" : ""}, and that is the most for one day. Go on after midnight UTC, or ask us for more.`,
      null,
      midnight(),
    );
}
export function came(a, n, from) {
  const u = upToday(a);
  u.bytes += n;
  const p = typeof from?.pass === "string" ? [...passes.values()].find((w) => w.c.id === from.pass) : from?.pass;
  if (p) p.came += n;
  if (from?.pass || from?.by?.startsWith("pass_")) u.passes += n;
  else if (from?.type === "app" || from?.app) u.apps += n;
}
// One string from the body becomes a file, or a job whose result we wait for.
export function takeFile(c, v, param, o = { sum: { n: 0 } }) {
  const label = /^files?\b/.test(param) ? null : param;
  if (Buffer.isBuffer(v?.bytes)) {
    onlySamples(c, v.bytes, param);
    mayCome(c);
    came(c.a, v.bytes.length, c);
    return addFile(c, v.name, { bytes: v.bytes, type: v.type, label });
  }
  if (typeof v !== "string")
    throw new Fail("invalid_option", `"${param}" must be text: a link, file_…, job_… or data:….`, param);
  if (/^https?:\/\//i.test(v)) {
    if (c.pass)
      throw new Fail(
        "missing_scope",
        "A web page's pass cannot fetch links. Send the file itself, or let your server start this job with its key.",
        param,
      );
    onlyHttps(v, param);
    onlySamples(c, v, param);
    mayCome(c);
    const f = addFile(c, nameOf(v), { status: "importing", label });
    fetchLink(c, f, v, {}, { html: o.html });
    return f;
  }
  if (v.startsWith("file_")) {
    const f = c.a.files.get(v);
    if (!may(c, f) || over(f))
      throw new Fail(
        "file_not_found",
        `There is no file "${v}", or it has been deleted. Check the id, or send the file again.`,
        param,
      );
    arrived(f, true, param);
    if (f.bytes && !f.made) onlySamples(c, f.bytes, param);
    if (f.status === "failed") {
      const e = new Fail(f.error.code, `${v} never arrived. ${f.error.message}`, param);
      e.body.retryable = false;
      throw e;
    }
    return f;
  } // sending the same id again cannot help: fetch it again
  if (v.startsWith("job_")) {
    const j = c.a.jobs.get(v);
    if (!may(c, j) && ((j?.hidden && j.by === c.sees) || may(c, c.a.removed.get(v))))
      throw new Fail("input_job_failed", `${v} has been deleted, so there is no file to give.`, param);
    if (!may(c, j)) throw new Fail("file_not_found", `There is no job "${v}".`, param);
    if (["failed", "canceled"].includes(j.status)) {
      const first = rootOf(j);
      throw new Fail(
        "input_job_failed",
        `${first.id} did not succeed (${first.error.code}), so there is no file to give. Mend that one and run it again.`,
        param,
      );
    }
    if (j.status === "succeeded" && !main(j).length)
      throw new Fail(
        "no_input_files",
        `${v} made no files.${j.files.length ? ` It read ${j.files[0].id}: give that.` : ""}`,
        param,
      );
    if (j.status === "succeeded" && !main(j).every(alive))
      throw new Fail("file_not_found", `The files of ${v} have been deleted.`, param);
    if (depth(j) >= 10) throw new Fail("invalid_option", "At most 10 jobs can wait on one another.", param);
    return j;
  }
  const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(v);
  if (m) {
    if (!/;base64$/i.test(m[2]) || !/^[A-Za-z0-9+/]*={0,2}$/.test(m[3]) || m[3].replace(/=+$/, "").length % 4 === 1)
      throw new Fail(
        "invalid_option",
        `"${param}" starts like data:… but is not written as data:<type>;base64,<the bytes in base64>.`,
        param,
      );
    const bytes = Buffer.from(m[3], "base64");
    if ((o.sum.n += bytes.length) > 10 * MB)
      throw new Fail(
        "request_too_large",
        "Files inside a request can be 10 MB together. Use POST /v1/files/start-upload.",
        param,
      );
    onlySamples(c, bytes, param);
    mayCome(c);
    came(c.a, bytes.length, c);
    return addFile(c, "file", { bytes, type: m[1], label });
  }
  throw new Fail("invalid_option", `"${param}" must be a link (https://…), file_…, job_… or data:….`, param);
}
