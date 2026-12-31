// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The driver of the Node.js library. Reads one scenario as one line of JSON, does what its `run` says, and writes one
// line of JSON back. Runs under Node.js, Bun and Deno:
//
//   NOVITORA_PACKAGES=<folder with node_modules> node drivers/node.mjs
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";

const given = JSON.parse(readFileSync(0, "utf8"));
// What a scenario puts behind the address begins with / or ?, so the address itself is over by then.
if (
  !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(given.base_url) ||
  !/^([/?][\w/?=]*)?$/.test(given.client?.base_url_ends ?? "")
) {
  console.error(
    `This driver takes a whole address of this machine, and not ${JSON.stringify(given.base_url + (given.client?.base_url_ends ?? ""))}.`,
  );
  process.exit(2);
}
const { run = {}, client: settings = {} } = given;

const HOME = resolve(process.env.NOVITORA_PACKAGES ?? ".");
const PACKAGE = join(HOME, "node_modules", "@novitora", "sdk");
/** The file that `import` or `require` would take. */
const entry = (name, way) => {
  let at = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")).exports[name];
  while (typeof at === "object") at = at[way] ?? at.node ?? at.default;
  return join(PACKAGE, at);
};
const load = (way) =>
  way === "require"
    ? createRequire(join(HOME, "x.js"))(entry("./node", way))
    : import(pathToFileURL(entry("./node", way)));
const sdk = await load(run.load ?? "import");
const { Novitora, fromPath, save, verifyWebhook } = sdk;

const number = (value) => (typeof value === "string" ? Number(value) : value);
const ms = (seconds) => (seconds === undefined ? undefined : number(seconds) * 1000);
const known = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const requestOptions = known({
  idempotencyKey: run.repeat_key,
  timeout: ms(run.timeout_s),
  retries: run.retries,
  signal: run.stop_after_ms ? AbortSignal.timeout(run.stop_after_ms) : undefined,
});
const waitOptions = known({ ...requestOptions, maxWait: ms(run.max_wait_s) });

/** A file on the disk, a link, or an id: as the scenario names it. */
const file = (one) => (typeof one !== "string" || /^(https?:|file_|job_|data:)/.test(one) ? one : fromPath(one));
const input = () =>
  known({
    file: run.file && file(run.file),
    files: run.files?.map(file),
    to: run.to,
    ...Object.fromEntries(Object.entries(run.more_files ?? {}).map(([field, one]) => [field, file(one)])),
    ...run.options,
  });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const did = { saved: [] };
/** What the library says about its work, for a scenario that looks at it. With `--told` every scenario has it, and a function that throws. */
const ALL_TOLD = process.env.NOVITORA_SUITE_TOLD === "1";
const onEvent = (event) => {
  did.told ??= [];
  did.told.push(event);
  if (ALL_TOLD) throw new Error("A function of the caller that throws.");
};
const keep = async (source, to = run.save_to) => did.saved.push(relative(process.cwd(), await save(source, to)));
let client;
let job;

const STEPS = {
  run: async () => {
    job = await client.run(run.tool, input(), waitOptions);
  },
  /** A queue that hands out the same work twice. */
  run_twice: async () => {
    const both = await Promise.all([1, 2].map(() => client.run(run.tool, input(), waitOptions)));
    did.same_job = both[0].id === both[1].id;
    [job] = both;
  },
  start: async () => {
    job = await client.start(run.tool, input(), requestOptions);
  },
  wait: async () => {
    job = await client.wait(run.by_id ? job.id : job, waitOptions);
  },
  save: () => keep(client.download(run.by_id ? job.id : job, requestOptions)),
  bytes: async () => {
    did.sha256 = sha256(await (await client.download(job, requestOptions)).bytes());
  },
  outputs: async () => {
    for await (const one of client.jobs.outputs(job.id)) await keep(client.download(one));
  },
  batch: async () => {
    job = await client.batches.run(run.tool, batchInput(), waitOptions);
    did.counts = job.counts;
  },
  get: async () => {
    job = await client.jobs.get(run.id ?? job.id);
  },
  cancel: async () => {
    job = await client.jobs.cancel(job.id);
  },
  delete: () => client.jobs.delete(job.id),
  account: async () => {
    did.value = await client.account.get();
  },
  tools: async () => {
    did.value = await client.tools.get(run.tool);
  },
  list: async () => {
    did.value = 0;
    for await (const _ of client.jobs.list(run.query)) did.value++;
  },
  upload: async () => {
    run.file = await client.files.upload(fromPath(run.file), requestOptions);
  },
  print: () => {
    console.error(inspect(client, { depth: 9, showHidden: true }), JSON.stringify(client), String(client));
  },
  /** Both handlers, each with a memory and a server of its own. Where they differ, both answers stand in `statuses`. */
  handle_webhook: async () => {
    const { webhookHandler, nodeWebhookHandler } = await import(pathToFileURL(entry("./webhooks", "import")));
    const { body, headers } = run.message;
    const { types = ["job.succeeded"], secret = run.message.with.secret, fails = 0, takes_ms: takes = 0 } = run.handler;
    const make = (handler) => {
      const own = { ran: 0 };
      const work = async () => {
        const time = ++own.ran;
        await new Promise((done) => setTimeout(done, takes));
        if (time <= fails) throw new Error("the work failed on purpose");
      };
      own.handler = handler(
        Object.fromEntries(types.map((type) => [type, work])),
        known({
          secret,
          onError: ALL_TOLD
            ? () => {
                throw new Error("A function of the caller that throws.");
              }
            : undefined,
        }),
      );
      return own;
    };
    const web = make(webhookHandler);
    const node = make(nodeWebhookHandler);
    const server = createServer(async (request, response) => {
      if (run.handler.body_was_read) {
        const parts = [];
        for await (const part of request) parts.push(part);
        request.body = JSON.parse(Buffer.concat(parts));
      }
      await node.handler(request, response);
    });
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    try {
      const address = `http://127.0.0.1:${server.address().port}/`;
      const message = { method: "POST", headers, body: body + (run.handler.body_ends ?? "") };
      const send = {
        web: async () => {
          const request = new Request(address, message);
          if (run.handler.body_was_read) await request.json();
          return (await web.handler(request)).status;
        },
        node: async () => (await fetch(address, message)).status,
      };
      did.statuses = [];
      for (const copies of run.deliver) {
        const both = [];
        for (const one of Object.values(send))
          both.push((await Promise.all(Array.from({ length: copies }, one))).sort((a, b) => a - b));
        const [first, second] = both;
        did.statuses.push(String(first) === String(second) ? first : { web: first, node: second });
      }
      did.ran = web.ran === node.ran ? web.ran : { web: web.ran, node: node.ran };
    } finally {
      server.close();
    }
  },
  check_webhook: async () => {
    const { body, headers, with: how, now } = run.message;
    const options = {
      secret: how.secret,
      publicKeys: how.public_keys,
      endpointId: how.endpoint_id,
      tolerance: number(how.tolerance),
      now: number(now ?? undefined),
    };
    for (let time = 0; time < (run.message.times ?? 1); time++) {
      const event = await verifyWebhook(body, headers, known(options));
      did.events = [...(did.events ?? []), { id: event.id, type: event.type }];
    }
  },
};

const tell = (error) => ({
  error: error?.name,
  is_ours: error instanceof sdk.NovitoraError,
  code: error?.code,
  status: error?.status,
  param: error?.param,
  message: String(error?.message),
  job: error?.job?.id,
  batch: error?.batch?.id,
  request_id: error?.requestId,
  repeat_key: error?.idempotencyKey,
  retry_after: error?.retryAfter,
});

const batchInput = () => (run.jobs ? { jobs: run.jobs.map((one) => ({ ...one, file: file(one.file) })) } : input());

/** What the guide tells people to do with such an error: wait for the job, or do the same again with the same key. */
const goOn = async (error) => {
  const again = { idempotencyKey: error.idempotencyKey };
  if (error.batch) job = await client.batches.wait(error.batch);
  else if (error.job) job = await client.wait(error.job);
  else if (run.do?.includes("batch")) job = await client.batches.run(run.tool, batchInput(), again);
  else job = await client.run(run.tool, input(), again);
  if (run.save_to) await keep(client.download(job));
};

const began = performance.now();
const steps = run.do ?? (run.save_to ? ["run", "save"] : ["run"]);
let result;
try {
  client = new Novitora(
    known({
      apiKey: settings.api_key ?? given.api_key,
      baseURL: given.base_url + (settings.base_url_ends ?? ""),
      timeout: ms(settings.timeout_s),
      retries: settings.retries,
      onEvent: run.listens || ALL_TOLD ? onEvent : undefined,
    }),
  );
  for (const step of steps) await STEPS[step]();
  result = { ends: "ok" };
} catch (error) {
  result = { ends: "error", ...tell(error) };
  if (run.print_error) console.error(inspect(error, { depth: 9, showHidden: true }), JSON.stringify(error));
  if (run.load_twice) result.is_ours_too = error instanceof (await load("require")).NovitoraError;
  if (run.go_on) {
    try {
      await goOn(error);
      result.went_on = "ok";
    } catch (second) {
      result.went_on = tell(second);
    }
  }
}
console.log(
  JSON.stringify({
    ...result,
    job: result.job ?? job?.id,
    job_status: job?.status,
    ...did,
    ms: Math.round(performance.now() - began),
  }),
);
process.exit(0);
