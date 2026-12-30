#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
/**
 * A server that answers like the Novitora API and does no real work. For tests of a client.
 *
 *   node server/main.mjs [port] [speed]
 *
 * port   8080 when it is left out, 0 for any free one
 * speed  how many times faster than usual the time of jobs runs, 1 when it is left out
 *
 * It listens on 127.0.0.1 and nowhere else, and calls nobody outside this machine. Its keys are made up:
 * nvt_live_eu_demo is one that may do everything.
 *
 * POST /_faults    what goes wrong with the nth call of a kind: faults.mjs
 * GET  /_journal   every call so far with its headers, and what was made of it
 * POST /_reset     starts again, with nothing in it
 */
import http from "node:http";
import { begin, worlds } from "./accounts.mjs";
import { base, MB, newId, SPEED, settle, sha } from "./basics.mjs";
import { isOnThisMachine } from "./call-out.mjs";
import { tools } from "./catalogue.mjs";
import { Fail } from "./errors.mjs";
import { faultFor, isAtOnce, kindOf, readFault, spoil } from "./faults.mjs";
import { handle } from "./requests.mjs";
import { Kept, send } from "./send.mjs";
import { forget } from "./webhooks.mjs";

const HOST = "127.0.0.1";
const MOST_IN_ONE_REQUEST = 120 * MB;
const MOST_CALLS_KEPT = 20_000;
const SHOWN = [
  "deprecation",
  "sunset",
  "request-id",
  "retry-after",
  "location",
  "idempotent-replayed",
  "content-disposition",
  "content-range",
  "accept-ranges",
  "etag",
].join(",");

let calls = [];
let faults = [];
let began = Date.now();

/** Whether the text of a Host or an Origin names this machine. */
const isLocal = (address) => URL.canParse(address) && isOnThisMachine(address);

/**
 * A web page that is open on this computer can reach this server too, and the server can reach what else runs here. So a
 * name that only points to this machine is refused, and so is every page that does not come from this machine itself.
 */
const refuse = ({ headers: { host, origin, "sec-fetch-site": from } }) => {
  if (!isLocal(`http://${host}`)) return `This server is called http://${HOST}:<port>, and nothing else.`;
  // A picture or a frame comes without an origin, but every browser says where it stands.
  const isFromElsewhere = origin === undefined ? from === "cross-site" : !isLocal(origin);
  return isFromElsewhere ? "Not from a web page of another machine." : null;
};

/** The whole body of a request. Beyond `most` it is thrown away, and the call hears that it was too much. */
const readAll = async (req, most) => {
  const pieces = [];
  let size = 0;
  for await (const piece of req) {
    size += piece.length;
    if (size <= most) pieces.push(piece);
    else pieces.length = 0;
  }
  return { bytes: Buffer.concat(pieces), size };
};

const journal = () => ({
  calls,
  jobs: worlds.flatMap((a) =>
    [...a.jobs.values()].map((j) => ({
      id: j.id,
      account: a.id,
      test: a.test,
      tool: j.tool,
      status: j.status,
      credits: j.credits,
      reference: j.reference,
      batch_id: j.batch?.id ?? null,
      asked: Object.fromEntries(Object.entries(j.body).filter(([name]) => !tools[j.tool].takes.has(name))),
      files: j.files.map((f) => ({
        name: f.name,
        size: f.size,
        label: f.label,
        sha256: f.sha256 ?? (f.bytes ? sha(f.bytes) : null),
      })),
      outputs: j.outputs.map((f) => ({
        name: f.name,
        size: f.size,
        label: f.label,
        sha256: f.sha256 ?? (f.bytes ? sha(f.bytes) : null),
      })),
    })),
  ),
});

/** The three addresses for whoever writes a test. */
const control = (req, path, body) => {
  if (path === "/_journal" && req.method === "GET") return journal();
  if (path === "/_reset" && req.method === "POST") {
    calls = [];
    faults = [];
    began = Date.now();
    forget();
    begin();
    return {};
  }
  if (path === "/_faults" && req.method === "POST") {
    let given;
    try {
      given = JSON.parse(body.toString());
    } catch {
      throw new Fail("invalid_request", "The body is not valid JSON.");
    }
    const more = [given].flat().map(readFault);
    faults.push(...more);
    return { faults: faults.length };
  }
  return null;
};

const tellFail = (kept, error, id) => {
  const fail = error instanceof Fail ? error : new Fail("internal_error", `Our fault: ${error.message}`);
  if (fail !== error) console.error(error);
  kept.writeHead(fail.status, { "content-type": "application/json", ...fail.headers });
  kept.end(JSON.stringify({ error: { ...fail.body, request_id: id } }));
};

const answer = async (req, res) => {
  const [path] = req.url.split("?");
  const no = refuse(req);
  if (no) {
    res.writeHead(403, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ error: { code: "refused_by_the_test_server", message: no } }));
    return;
  }
  const isControl = ["/_faults", "/_journal", "/_reset"].includes(path);
  const id = newId("req");
  const kept = new Kept();
  const call = { n: calls.length + 1, at_ms: Date.now() - began, kind: kindOf(req.method, path), method: req.method };
  Object.assign(call, { path: req.url, headers: { ...req.headers }, request_id: id, status: null, ended: "open" });
  const fault = isControl ? null : faultFor(faults, req.method, path);
  if (!isControl && calls.length < MOST_CALLS_KEPT) calls.push(call);
  if (fault) call.fault = fault.do;

  if (!isControl && isAtOnce(faults, req.method, path))
    req.url = req.url.replace(/([?&])wait=\d+&?/, "$1").replace(/[?&]$/, "");
  if (["ignore_range", "pack"].includes(fault?.do)) delete req.headers.range;
  const { bytes, size } = await readAll(req, MOST_IN_ONE_REQUEST);
  Object.assign(call, { body_size: size, body_sha256: size ? sha(bytes) : null });
  if (/json/.test(req.headers["content-type"] ?? "") && size && size < 65536) call.body = bytes.toString();
  if (isControl) {
    try {
      const said = control(req, path, bytes);
      if (!said) throw new Fail("not_found", `There is no ${req.method} ${path}.`);
      kept.writeHead(200, { "content-type": "application/json" });
      kept.end(JSON.stringify(said));
    } catch (error) {
      tellFail(kept, error, id);
    }
    await send(res, kept, null);
    return;
  }

  kept.setHeader("access-control-allow-origin", "*");
  kept.setHeader("access-control-expose-headers", SHOWN);
  kept.setHeader("request-id", id);
  if (!fault?.before) {
    try {
      await handle(Object.assign(req, { bytes, size }), kept);
    } catch (error) {
      tellFail(kept, error, id);
    }
  }
  const said = fault ? spoil(fault, kept) : kept;
  call.status = said.status;
  call.ended = await send(res, said, fault);
};

const [port = "8080", speed = "1"] = process.argv.slice(2);
if (!/^\d{1,5}$/.test(port) || !(Number(speed) > 0)) {
  console.error("Usage: node server/main.mjs [port] [speed]");
  process.exit(2);
}
const server = http.createServer((req, res) => {
  res.on("error", () => {}); // the client left while we were writing
  answer(req, res).catch((error) => {
    // The client left before all of its request was here.
    if (!req.complete) return;
    console.error(error);
    res.destroy();
  });
});
server.on("clientError", (_error, socket) => socket.destroy());
server.listen(Number(port), HOST, () => {
  settle(`http://${HOST}:${server.address().port}`, Number(speed));
  begin();
  console.log(`Test server on ${base}/v1 (time x${SPEED}). Key: nvt_live_eu_demo`);
});
