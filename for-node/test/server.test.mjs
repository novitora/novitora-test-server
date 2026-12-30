// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// What the package itself adds to the server. How the server answers is tested by the scenarios of this repository.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { createRequire } from "node:module";
import { test } from "node:test";
import { startTestServer } from "../index.mjs";
import { exampleOf } from "../server/results.mjs";

const run = async (server, tool = "convert", body = {}, headers = {}) => {
  const answer = await fetch(`${server.url}/v1/tools/${tool}?wait=50`, {
    method: "POST",
    headers: { authorization: `Bearer ${server.key}`, "content-type": "application/json", ...headers },
    body: JSON.stringify({
      file: "https://files.example/invoice.docx",
      ...(tool === "convert" && { to: "pdf" }),
      ...body,
    }),
  });
  const said = await answer.json();
  return { status: answer.status, retryAfter: answer.headers.get("retry-after"), job: said, code: said.error?.code };
};
/** A program of a customer that hears webhooks. */
const receiver = async () => {
  const events = [];
  const server = http.createServer(async (request, response) => {
    const body = (await request.toArray()).join("");
    events.push({ headers: request.headers, body, at: Date.now(), ...JSON.parse(body) });
    response.end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const until = async (count) => {
    const end = Date.now() + 8000;
    while (events.length < count && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(events.length, count);
    return events;
  };
  return {
    url: `http://127.0.0.1:${server.address().port}/hook`,
    until,
    close: () => server.close(),
  };
};

test("a job gives a file that is a real one, and stands in jobs and calls", async (t) => {
  const server = await startTestServer();
  t.after(() => server.stop());
  const { job } = await run(server, "convert", { reference: "order-7" }, { "idempotency-key": "one" });
  assert.equal(job.status, "succeeded");
  const file = Buffer.from(await (await fetch(job.download_url)).arrayBuffer());
  assert.equal(file.subarray(0, 5).toString(), "%PDF-");
  const [{ paid, credits, idempotency_key, reference }] = server.jobs;
  assert.deepEqual(
    { paid, credits, idempotency_key, reference },
    { paid: true, credits: 2, idempotency_key: "one", reference: "order-7" },
  );
  assert.deepEqual(
    server.calls.map(({ method, status }) => [method, status]),
    [
      ["POST", 201],
      ["GET", 200],
    ],
  );
  assert.ok(!JSON.stringify(server.calls).includes(server.key));
});

test("fail: the next jobs, one after the other, then all is well again", async (t) => {
  const server = await startTestServer();
  t.after(() => server.stop());
  server.fail("convert", "password_required");
  server.fail("convert", "file_damaged", { times: 2 });
  const codes = [];
  for (let job = 0; job < 4; job++) codes.push((await run(server)).code);
  assert.deepEqual(codes, ["password_required", "file_damaged", "file_damaged", undefined]);
  assert.equal(server.jobs.filter(({ paid }) => paid).length, 1);
  assert.throws(
    () => server.fail("convert", "too_slow"),
    /never fails with "too_slow". It can fail with: unsupported_conversion/,
  );
  assert.throws(() => server.fail("convrt", "file_damaged"), /Did you mean "convert"/);
  server.fail("convert", "insufficient_credits");
  assert.equal((await run(server)).status, 402);
  assert.equal(server.jobs.length, 4);
});

test("loseAnswer: the job is there and paid once, however often it is started with the same key", async (t) => {
  const server = await startTestServer();
  t.after(() => server.stop());
  server.loseAnswer("convert", { times: 2 });
  const start = () => run(server, "convert", {}, { "idempotency-key": "same" });
  await assert.rejects(start);
  await assert.rejects(start);
  assert.equal((await start()).job.status, "succeeded");
  assert.equal(server.jobs.length, 1);
  assert.deepEqual(server.calls.map(({ ended }) => ended).slice(0, 2), ["dropped", "dropped"]);
});

test("words of the same kind stand in line, and a word that is spelled wrong is refused with all beside it", async (t) => {
  const server = await startTestServer();
  t.after(() => server.stop());
  server.loseAnswer("convert");
  server.loseAnswer("convert");
  await assert.rejects(() => run(server));
  await assert.rejects(() => run(server));
  assert.equal((await run(server)).job.status, "succeeded");
  assert.throws(() => server.limit({ second: 5 }), /takes no "second"/);
  assert.throws(() => server.loseAnswer("convert", { time: 3 }), /takes no "time"/);
  const swap = { do: "fail_job", tool: "convert", code: "password_required" };
  assert.throws(
    () => server.fault([{ do: "lose_answer", tool: "convert" }, swap, { do: "not_a_fault" }]),
    /"do" is one of/,
  );
  assert.equal((await run(server)).job.status, "succeeded");
});

test("slow and limit", async (t) => {
  const server = await startTestServer();
  t.after(() => server.stop());
  server.slow("merge-pdf", 1);
  const began = Date.now();
  const files = ["https://files.example/a.pdf", "https://files.example/b.pdf"];
  await run(server, "merge-pdf", { file: undefined, files });
  assert.ok(Date.now() - began >= 1000);
  server.limit({ seconds: 3 });
  const refused = await run(server);
  assert.deepEqual([refused.status, refused.code, refused.retryAfter], [429, "rate_limited", "3"]);
  assert.equal((await run(server)).status, 201);
});

test("webhooks: signed, twice, in the wrong order, late", async (t) => {
  const server = await startTestServer();
  t.after(() => server.stop());
  const mine = await receiver();
  t.after(() => mine.close());
  const start = (reference) => run(server, "convert", { webhook_url: mine.url, reference });
  server.webhookTwice();
  await start("twice");
  const [first, second] = await mine.until(2);
  assert.equal(first.id, second.id);
  const { "webhook-id": id, "webhook-timestamp": time, "webhook-signature": signature } = first.headers;
  const secret = Buffer.from(server.webhookSecret.slice("whsec_".length), "base64");
  const right = createHmac("sha256", secret).update(`${id}.${time}.${first.body}`).digest("base64");
  assert.ok(signature.split(" ").includes(`v1,${right}`));
  server.webhooksSwapped();
  await start("one");
  await start("two");
  assert.deepEqual(
    (await mine.until(4)).slice(2).map(({ data }) => data.reference),
    ["two", "one"],
  );
  server.webhookLate(1);
  const began = Date.now();
  await start("late");
  assert.ok((await mine.until(5))[4].at - began >= 1000);
});

test("two servers know nothing of each other, reset forgets, and a stopped one says so", async (t) => {
  const { startTestServer: required } = createRequire(import.meta.url)("../index.cjs");
  const one = await startTestServer();
  t.after(() => one.stop());
  const two = await required();
  await run(one);
  assert.equal(one.jobs.length, 1);
  assert.equal(two.jobs.length, 0);
  one.fail("convert", "file_damaged", { times: Number.POSITIVE_INFINITY });
  assert.equal((await run(one)).code, "file_damaged");
  assert.equal((await run(one)).code, "file_damaged");
  one.reset();
  assert.equal((await run(one)).job.status, "succeeded");
  assert.equal(one.jobs.length, 1);
  await two.stop();
  assert.throws(() => two.jobs, /was stopped/);
  await assert.rejects(startTestServer({ prot: 1 }), /not "prot"/);
});

test("every format that a tool writes has a small file here, but for the raw files of cameras", async (t) => {
  const server = await startTestServer();
  t.after(() => server.stop());
  const ask = async (list) => (await (await fetch(`${server.url}/v1/${list}`)).json()).data;
  const formats = new Set((await ask("formats")).flatMap((format) => format.converts_to));
  // These give back the format they get.
  for (const { name, accepts } of await ask("tools"))
    if (["add-watermark", "compress-image", "crop-image", "edit-metadata", "remove-metadata"].includes(name))
      for (const format of accepts) formats.add(format);
  assert.deepEqual([...formats].filter((format) => !exampleOf(format)).sort(), [
    "arw",
    "cr2",
    "dng",
    "nef",
    "orf",
    "raf",
    "rw2",
  ]);
});
