// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The server's own promises: it is reached from this machine only, and its mistakes are the ones that were asked for.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { inflateRawSync } from "node:zlib";

const KEY = { authorization: "Bearer nvt_live_eu_demo" };
let child;
let address;
before(async () => {
  child = spawn(process.execPath, [join(import.meta.dirname, "..", "server", "main.mjs"), "0", "20"]);
  address = await new Promise((ready) => {
    child.stdout.on("data", (text) => ready(/on (\S+)\/v1 /.exec(text)[1]));
  });
});
after(() => child.kill());
beforeEach(() => fetch(`${address}/_reset`, { method: "POST" }));

const fault = async (...all) => {
  const response = await fetch(`${address}/_faults`, { method: "POST", body: JSON.stringify(all) });
  return { status: response.status, answer: await response.json() };
};
const account = (more = {}) => fetch(`${address}/v1/account`, { headers: KEY, redirect: "manual", ...more });
/** fetch() sets these headers itself, so a request with others is made by hand. */
const raw = (path, { method = "GET", headers = {}, body } = {}) =>
  new Promise((done, fail) => {
    const request = http.request(address + path, { method, headers }, (response) => {
      response.resume();
      done(response.statusCode);
    });
    request.on("error", fail);
    request.end(body);
  });

test("nobody outside of this machine reaches it", async () => {
  const outside = Object.values(networkInterfaces())
    .flat()
    .find(({ internal, family }) => !internal && family === "IPv4");
  if (!outside) return;
  await assert.rejects(fetch(address.replace("127.0.0.1", outside.address), { signal: AbortSignal.timeout(2000) }));
});

test("a name that only points to this machine is refused, and so is a web page from elsewhere", async () => {
  assert.equal(await raw("/v1/account", { headers: { ...KEY, host: "evil.example" } }), 403);
  const evil = { origin: "https://evil.example" };
  assert.equal(await raw("/_journal", { headers: evil }), 403);
  assert.equal(await raw("/_faults", { method: "POST", headers: evil, body: "[]" }), 403);
  // A result can be sent on to an address, so not even a test key may start something from there.
  const body = JSON.stringify({ file: "https://novitora.com/samples/photo.jpg", to: "png" });
  const start = { "content-type": "application/json", authorization: "Bearer nvt_test_eu_demo" };
  assert.equal(await raw("/v1/tools/convert", { method: "POST", headers: { ...start, ...evil }, body }), 403);
  assert.equal(await raw("/v1/tools/convert", { method: "POST", headers: start, body }), 201);
  assert.equal(await raw("/v1/account", { headers: { origin: "null", ...KEY } }), 403);
  assert.equal(await raw("/_journal", { headers: { "sec-fetch-site": "cross-site" } }), 403);
  assert.equal(await raw("/_journal", { headers: { "sec-fetch-site": "same-site" } }), 200);
  assert.equal(await raw("/_journal", { headers: { origin: "http://localhost:3000" } }), 200);
});

test("a fault happens as often as it was asked for, and then no more", async () => {
  await fault({ call: "account", do: "status", status: 503, nth: 2, times: 2 });
  const got = [];
  for (let n = 0; n < 5; n++) got.push((await account()).status);
  assert.deepEqual(got, [200, 503, 503, 200, 200]);
});

test("a redirect leads where the fault says", async () => {
  await fault({ call: "account", do: "redirect", to: "/v1/elsewhere", status: 307 });
  const { status, headers } = await account();
  assert.equal(status, 307);
  assert.equal(headers.get("location"), "/v1/elsewhere");
});

test("a part of an answer says which part it is, and a packed one that it is packed", async () => {
  const whole = await (await account()).text();
  await fault({ call: "account", do: "only_a_part", from_byte: 5 });
  const part = await account();
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 5-${whole.length - 1}/${whole.length}`);
  assert.equal(await part.text(), whole.slice(5));
  await fault({ call: "account", do: "pack" });
  const packed = await account();
  assert.equal(packed.headers.get("content-encoding"), "gzip");
  assert.equal(await packed.text(), whole);
  await fault({ call: "account", do: "pack", damaged: true });
  await assert.rejects(account().then((answer) => answer.text()));
  // Whoever does not look at the checksum gets as many bytes as before, and one of them is wrong.
  // It is the whole file, also for who asks for the rest of it.
  const right = Buffer.from(await (await fetch(`${address}/_sample/invoice.pdf`)).arrayBuffer());
  const ranged = { headers: { range: "bytes=5-" } };
  assert.equal((await fetch(`${address}/_sample/invoice.pdf`, ranged)).status, 206);
  await fault({ call: "GET /_sample/*", do: "pack", damaged: true });
  const { status, bytes } = await new Promise((done, fail) => {
    http
      .get(`${address}/_sample/invoice.pdf`, ranged, async (response) => {
        const parts = [];
        for await (const part of response) parts.push(part);
        done({ status: response.statusCode, bytes: Buffer.concat(parts) });
      })
      .on("error", fail);
  });
  assert.equal(status, 200);
  const unpacked = inflateRawSync(bytes.subarray(10));
  assert.equal(unpacked.length, right.length);
  assert.equal(unpacked.filter((byte, at) => byte !== right[at]).length, 1);
  await fault({ call: "HEAD /_sample/*", do: "pack" });
  const head = await fetch(`${address}/_sample/invoice.pdf`, { method: "HEAD" });
  assert.equal(head.headers.get("content-encoding"), null);
  assert.equal(head.headers.get("content-length"), `${right.length}`);
});

test("a changed answer changes nothing else in the server", async () => {
  await fault({ call: "account", do: "change_answer", set: { "__proto__.text": "everywhere", name: "Other" } });
  assert.equal((await (await account()).json()).name, "Other");
  // A fault without a text of its own would now find that one, if it had reached what every object has in common.
  await fault({ call: "account", do: "status", status: 500 });
  assert.match(await (await account()).text(), /internal_error/);
});

test("a fault that nobody knows is refused, and says what there is", async () => {
  for (const one of [
    { do: "explode" },
    { do: "cut", colour: 1 },
    { call: "lunch", do: "cut" },
    { do: "cut", nth: 0 },
    { do: "cut", size: "chunked" },
    { do: "slow", bytes: 0 },
    { do: "late", ms: "100" },
    { do: "status", times: 2, for_ms: 100 },
    { do: "status", for_ms: 0 },
    { call: 7, do: "cut" },
    { do: ["cut"] },
    { do: "status", status: 99 },
    7,
  ])
    assert.equal((await fault(one)).status, 400, JSON.stringify(one));
});

test("an upload link lasts as long as we said, and a file is made of bytes", async () => {
  const send = (path, body, type = "application/json") =>
    fetch(`${address}${path}`, {
      method: "POST",
      headers: { ...KEY, "content-type": type },
      body: JSON.stringify(body),
    });
  const { upload } = await (await send("/v1/files/start-upload", { name: "a.pdf", size: 4 })).json();
  const [{ url }] = upload.parts;
  const put = async (to) => (await fetch(to, { method: "PUT", body: "%PDF" })).status;
  assert.equal(await put(url.replace(/-\d+\/1$/, "-1/1")), 404);
  assert.equal(await put(url.replace(/-\d+\/1$/, "-9999999999/1")), 404);
  assert.equal(await put(`${address}/_upload`), 404);
  assert.equal(await put(url), 200);
  const form = "application/x-www-form-urlencoded";
  assert.equal((await send("/v1/files", { file: { bytes: "abc", name: "a.txt" } }, form)).status, 422);
  assert.equal((await send("/v1/tools/convert", { file: { bytes: 1 }, to: "png" })).status, 422);
  assert.equal((await send("/v1/batches/compress-pdf", { files: ["file_a"], reference: { a: 1 } })).status, 422);
});

test("what broke on the way stands in the journal, and a reset forgets it", async () => {
  await fault({ call: "account", do: "drop_answer" });
  await assert.rejects(account());
  const { calls } = await (await fetch(`${address}/_journal`)).json();
  assert.deepEqual(
    calls.map(({ kind, status, ended, fault: name }) => [kind, status, ended, name]),
    [["account", 200, "dropped", "drop_answer"]],
  );
  await fetch(`${address}/_reset`, { method: "POST" });
  assert.deepEqual((await (await fetch(`${address}/_journal`)).json()).calls, []);
  assert.equal((await account()).status, 200);
});

test("a key can be switched off, changed and ended, and a team stopped, and a reset undoes it", async () => {
  const post = async (path) => (await fetch(address + path, { method: "POST" })).text();
  const look = async (key) => {
    const response = await fetch(`${address}/v1/account`, { headers: { authorization: `Bearer ${key}` } });
    return response.status;
  };
  const { key } = JSON.parse(await post("/_website/make/one"));
  assert.equal(await look(key), 200);
  for (const [stop, start, status] of [
    ["_website/off", "_website/on", 401],
    ["_website/over", "_website/on", 401],
    ["_switch/stop", "_switch/let-in", 403],
  ]) {
    await post(`/${stop}/${key}`);
    assert.equal(await look(key), status, stop);
    await post(`/${start}/${key}`);
    assert.equal(await look(key), 200, start);
  }
  await post(`/_website/ends/${key}?at=${new Date(Date.now() - 1000).toISOString()}`);
  assert.equal(await look(key), 401);
  await post(`/_website/on/${key}`);
  const changed = JSON.parse(await post(`/_website/change/${key}`)).key;
  assert.deepEqual([await look(key), await look(changed)], [401, 200]);
  await post("/_reset");
  assert.equal(await look(changed), 401);
  assert.equal((await account()).status, 200);

  await post("/_reset");
  // What a test does here is no call of the program: no fault meets it, and nobody counts it.
  await fault({ do: "status", status: 500 });
  const own = JSON.parse(await post("/_website/make/two")).key;
  assert.deepEqual(await (await fetch(`${address}/_calls`)).json(), []);
  assert.equal(await look(own), 500);
});

test("subtitles can be a file that was there before, and only what the job works on has to be a film", async () => {
  const film = "https://novitora.com/samples/film.mp4";
  const post = async (path, body) => {
    const more = body instanceof FormData ? {} : { "content-type": "application/json" };
    const response = await fetch(`${address}/v1${path}`, {
      method: "POST",
      headers: { ...KEY, ...more },
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
    return response.json();
  };
  const form = new FormData();
  form.set("file", new Blob(["1\n00:00:01,000 --> 00:00:02,000\nHello\n"]), "film.srt");
  const { id } = await post("/files", form);
  const add = (body) => post("/tools/add-subtitles?wait=20", body);
  const { status, inputs } = await add({ file: film, subtitles: id });
  assert.deepEqual([status, ...inputs.map(({ label }) => label)], ["succeeded", null, "subtitles"]);
  const { outputs } = await post("/tools/transcribe?wait=20", { file: film });
  const made = outputs.find(({ name }) => name.endsWith(".srt"));
  assert.equal((await add({ file: film, subtitles: made.id })).status, "succeeded");
  for (const [body, param] of [
    [{ file: id, subtitles: id }, "file"],
    [{ file: film, subtitles: film }, "subtitles"],
    [{ file: film, subtitles: outputs.find(({ name }) => name.endsWith(".txt")).id }, "subtitles"],
  ]) {
    const { error } = await add(body);
    assert.deepEqual([error.code, error.param], ["unsupported_file", param]);
  }
});

/** Starts a batch of conversions to JPG with a key of its own, waits for its end, and gives back its id or the error's code. */
const batch = async (repeatKey, more = {}) => {
  const response = await fetch(`${address}/v1/batches/convert?wait=20`, {
    method: "POST",
    headers: { ...KEY, "content-type": "application/json", "idempotency-key": repeatKey },
    body: JSON.stringify({ files: ["https://novitora.com/samples/a.pdf"], to: "jpg", ...more }),
  });
  const { id, error } = await response.json();
  return id ?? error.code;
};

test("a batch sent again with its key is the same one, and a new address hears of it too", async () => {
  const heard = [];
  const listener = http.createServer((request, response) => {
    request.resume();
    heard.push(request.url);
    response.end();
  });
  await new Promise((ready) => listener.listen(0, "127.0.0.1", ready));
  const to = (path) => ({ webhook_url: `http://127.0.0.1:${listener.address().port}/${path}` });
  try {
    const first = await batch("one", to("first"));
    assert.match(first, /^batch_/);
    assert.equal(await batch("one", to("second")), first);
    assert.equal(await batch("one", { to: "png" }), "idempotency_key_reused");
    assert.equal(await batch("one", { files: ["https://novitora.com/samples/b.pdf"] }), "idempotency_key_reused");
    for (let i = 0; i < 100 && heard.length < 2; i++) await new Promise((next) => setTimeout(next, 20));
    assert.deepEqual(heard, ["/first", "/second"]);
  } finally {
    listener.close();
  }
});

test("files that are missing fail alone, and the rest of their batch goes on", async () => {
  const response = await fetch(`${address}/v1/batches/convert?wait=20`, {
    method: "POST",
    headers: { ...KEY, "content-type": "application/json" },
    body: JSON.stringify({ files: ["file_a", "file_b", "https://novitora.com/samples/a.pdf"], to: "jpg" }),
  });
  assert.equal(response.status, 201);
  const { counts } = await response.json();
  assert.deepEqual([counts.failed, counts.succeeded], [2, 1]);
});

test("when nothing in a batch succeeded, its key is free for another request", async () => {
  const broken = await batch("free", { files: ["https://novitora.com/samples/broken.pdf"] });
  const good = await batch("free");
  assert.match(good, /^batch_/);
  assert.notEqual(good, broken);
  assert.equal(await batch("free"), good);
});

test("a batch that is refused as a whole costs no unpaid minutes, whatever stood before the wrong file", async () => {
  const headers = { authorization: "Bearer nvt_live_eu_new", "content-type": "application/json" };
  const ask = async (path, body) =>
    (
      await fetch(`${address}/v1/${path}`, { method: body ? "POST" : "GET", headers, body: JSON.stringify(body) })
    ).json();
  const { id: ready } = await ask("files/import", { url: "https://novitora.com/samples/a.pdf" });
  const { id: unsent } = await ask("files/start-upload", { name: "a.pdf", size: 100 });
  assert.equal((await ask("jobs?limit=1")).data.length, 0);
  for (const before of [ready, "file_missing"]) {
    const { error } = await ask("batches/convert", { files: [...Array(13).fill(before), unsent], to: "jpg" });
    assert.deepEqual([error.code, error.param], ["file_not_uploaded", "files[13]"]);
    assert.equal((await ask("account")).caller.unpaid_minutes_left, 100);
  }
  assert.equal((await ask("jobs?limit=1")).data.length, 0);
});

test("a word behind the ? that is not there gets no made-up suggestion", async () => {
  const message = async (path) => (await (await fetch(`${address}/v1/${path}`, { headers: KEY })).json()).error.message;
  assert.equal(await message("account?wait=10"), 'There is no "wait" here.');
  assert.match(await message("jobs?limt=10"), /Did you mean "limit"\?$/);
});

test("a file says its checksum, other bytes than those of Content-Digest are refused, and a download says it too", async () => {
  const digest = (bytes, how) => createHash("sha256").update(bytes).digest(how);
  const saying = (bytes) => ({ "content-digest": `sha-256=:${digest(bytes, "base64")}:` });
  const start = async (size, more) => {
    const body = JSON.stringify({ name: "a.pdf", size, ...more });
    const headers = { ...KEY, "content-type": "application/json" };
    return (await fetch(`${address}/v1/files/start-upload`, { method: "POST", headers, body })).json();
  };
  const read = async ({ id }) => (await fetch(`${address}/v1/files/${id}`, { headers: KEY })).json();
  const put = (url, body, headers) => fetch(url, { method: "PUT", body, headers });

  const one = await start(4);
  assert.equal(one.sha256, null);
  await fault({ call: "part", do: "arrives_changed" });
  const refused = await put(one.upload.parts[0].url, "%PDF", saying("%PDF"));
  assert.deepEqual([refused.status, (await refused.json()).error.retryable], [409, true]);
  assert.equal((await put(one.upload.parts[0].url, "%PDF", saying("%PDF"))).status, 200);
  const { sha256, sha256_parts: none } = await read(one);
  assert.deepEqual([sha256, none], [digest("%PDF", "hex"), null]);
  const there = await fetch(`${address}/v1/files/${one.id}/content`, { headers: { ...KEY, range: "bytes=1-" } });
  assert.equal(there.headers.get("repr-digest"), saying("%PDF")["content-digest"]);

  // Two parts of the same size, and a small third one.
  const parts = ["a", "b", "c"].map((letter, i) => Buffer.alloc(i < 2 ? 5_242_880 : 7, letter));
  const sizes = { size: 5_242_880 * 2 + 7, more: { part_size: 5_242_880 } };
  const ofParts = async () => {
    const file = await start(sizes.size, sizes.more);
    for (const [i, { url }] of file.upload.parts.entries())
      assert.equal((await put(url, parts[i], saying(parts[i]))).status, 200);
    return (await read(file)).sha256_parts;
  };
  const inOrder = (...order) => digest(Buffer.concat(order.map((i) => digest(parts[i]))), "hex");
  await fault({ call: "start_upload", do: "swap_parts" });
  assert.equal(await ofParts(), inOrder(1, 0, 2));
  assert.equal(await ofParts(), inOrder(0, 1, 2));
});
