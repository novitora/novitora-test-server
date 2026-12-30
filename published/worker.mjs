// Tries the published Node.js library inside a Cloudflare Worker, as Cloudflare's own tool runs one on a computer. A
// Worker has no files and no Node.js, so stranger/try.mjs cannot try it there. The answer has the same form.
//
//   NOVITORA_API_KEY=<a test key> node published/worker.mjs node <version> --from <npm|folder> [--folder <path>]
//     --runtime <wrangler> --json <file>
//
// `step`: install, first_call (the Worker does not start with the library in it, or a first call fails), whole_job, webhook.
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs, stripVTControlCharacters } from "node:util";

const SAMPLE = new URL("../stranger/invoice.docx", import.meta.url);
const PLAIN = `export default { fetch: () => new Response("ready") };\n`;
const WORKER = `import { Novitora, verifyWebhook, WebhookVerificationError } from "@novitora/sdk";
const steps = {
  "/": () => "ready",
  "/first_call": async (request, novitora) => { await novitora.account.get(); return "ok"; },
  "/whole_job": async (request, novitora) => {
    const file = new File([await request.arrayBuffer()], "invoice.docx");
    const job = await novitora.run("convert", { file, to: "pdf" }, { idempotencyKey: crypto.randomUUID() });
    return (await novitora.download(job)).bytes();
  },
  "/webhook": async (request) => {
    const { secret, headers, good, changed } = await request.json();
    const event = await verifyWebhook(good, new Headers(headers), { secret });
    if (event.type !== "job.succeeded") throw new Error("the event came out wrong");
    const refused = await verifyWebhook(changed, new Headers(headers), { secret })
      .then(() => false, (error) => error instanceof WebhookVerificationError);
    if (!refused) throw new Error("a changed message passed as a real one");
    return "ok";
  },
};
export default {
  async fetch(request) {
    try {
      const novitora = new Novitora({ apiKey: request.headers.get("x-key") ?? "none" });
      return new Response(await steps[new URL(request.url).pathname](request, novitora));
    } catch (error) {
      return new Response(String(error), { status: 500, headers: { "x-api-status": String(error?.status ?? "") } });
    }
  },
};
`;

class Fault extends Error {
  constructor(step, message) {
    super(message);
    this.step = step;
  }
}
/** Something else is in the way, so nothing can be said about the library. */
class NoFault extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

const { values: given, positionals } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(["from", "folder", "runtime", "json"].map((name) => [name, { type: "string" }])),
});
const [kind, version] = positionals;
if (kind !== "node" || !/^\d[\w.+-]*$/.test(version ?? "") || !given.runtime || !given.json)
  throw new Error("usage: see the first lines of published/worker.mjs");
const key = process.env.NOVITORA_API_KEY ?? "";
/** Nothing that leaves this program holds a key, or a link that opens a file. */
const clean = (text) =>
  (key ? String(text).replaceAll(key, "***") : String(text))
    .replace(/nvt_(live|test)_\w+/g, "***")
    .replace(/(https?:\/\/[^\s/"'<>]+)\/[^\s"'<>]*/g, "$1/…")
    .slice(0, 300);

const root = await mkdtemp(join(tmpdir(), "worker-"));
// Nothing of this machine for npm, Cloudflare's tool and the library: no key, no token, no settings.
const env = {
  PATH: process.env.PATH,
  LANG: process.env.LANG ?? "C.UTF-8",
  HOME: root,
  TMPDIR: root,
  NO_COLOR: "1",
  npm_config_userconfig: join(root, "npmrc"),
  npm_config_globalconfig: join(root, "npmrc-global"),
  npm_config_cache: join(root, "npm-cache"),
};
const seconds = {};
const running = [];
const timed = async (name, work) => {
  const start = Date.now();
  const done = await work();
  seconds[name] = Math.round((Date.now() - start) / 100) / 10;
  return done;
};

/** Starts a program in a group of its own, so that whatever it starts ends with it. */
const start = (command, args, cwd) => {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const program = { child, all: "", ended: null };
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (program.all += part));
  program.over = new Promise((done) => {
    const end = (how) => {
      program.ended ??= how;
      done();
    };
    child.once("error", (error) => end(error.message));
    child.once("close", (code) => end(code ?? "killed"));
  });
  running.push(program);
  return program;
};
const run = async (command, args, cwd) => {
  const program = start(command, args, cwd);
  await Promise.race([program.over, wait(180_000, null, { ref: false })]);
  if (program.ended === null) {
    stop(program);
    throw new NoFault("setup", `${command} was still running after three minutes`);
  }
  return program;
};
const stop = ({ child }) => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // It is over already.
  }
};
const freePort = () =>
  new Promise((done, failed) => {
    const server = createServer().once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

/** Starts a Worker and gives its address, or null when it does not answer within a minute. */
async function serve(name, code) {
  const folder = join(root, name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "worker.js"), code);
  await writeFile(
    join(folder, "wrangler.toml"),
    `name = "published"\nmain = "worker.js"\ncompatibility_date = "2026-09-28"\nsend_metrics = false\n`,
  );
  const [port, inspector] = [await freePort(), await freePort()];
  const args = ["dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspector)];
  const program = start(given.runtime, args, folder);
  const address = `http://127.0.0.1:${port}`;
  for (const end = Date.now() + 60_000; Date.now() < end && program.ended === null; await wait(300)) {
    const answer = await fetch(address, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
    if (answer && (await answer.text()) === "ready") return { address, program };
  }
  stop(program);
  return { address: null, program };
}

const answer = { package: kind, version, runtime: null, outcome: "ok", step: null, reason: null, error: null, seconds };
try {
  const about = await run(given.runtime, ["--version"], root);
  const found = /\d+\.\d+\.\d+/.exec(about.all)?.[0];
  if (!found) throw new Error("wrangler does not start here");
  answer.runtime = `wrangler ${found}`;
  // Without the library first: a tool of Cloudflare's that does not work today is no fault of ours.
  const plain = await serve("plain", PLAIN);
  if (!plain.address) throw new Error("a Worker without the library does not start here either");
  stop(plain.program);

  const folder = join(root, "worker");
  await mkdir(folder);
  await writeFile(join(folder, "package.json"), '{ "name": "me", "private": true, "type": "module" }');
  const packed = given.folder && (await readdir(given.folder)).find((name) => name.endsWith(".tgz"));
  if (given.folder && !packed) throw new Error("no packed file in the folder");
  const wanted = packed ? resolve(given.folder, packed) : `@novitora/sdk@${version}`;
  const install = ["install", "--no-audit", "--no-fund", wanted];
  let installed = await timed("install", () => run("npm", install, folder));
  if (installed.ended !== 0) {
    if (!(await fetch("https://registry.npmjs.org/@novitora%2fsdk").catch(() => null))?.ok)
      throw new Error("the registry does not answer");
    installed = await timed("install", () => run("npm", install, folder));
  }
  if (installed.ended !== 0) throw new Fault("install", "npm could not install it");

  const { address, program } = await serve("worker", WORKER);
  if (!address) {
    const why =
      stripVTControlCharacters(program.all)
        .split("\n")
        .find((line) => line.includes("[ERROR]")) ?? "it did not say why";
    throw new Fault("first_call", `the Worker does not start with the library: ${why.trim()}`);
  }
  const ask = async (step, body) => {
    const reply = await fetch(`${address}/${step}`, {
      method: "POST",
      body,
      headers: { "x-key": key },
      signal: AbortSignal.timeout(180_000),
    }).catch((error) => {
      throw new Fault(step, `the Worker gave no answer: ${error.message}`);
    });
    const bytes = Buffer.from(await reply.arrayBuffer());
    // What the API itself answered to the library: too much for the key, or a fault of its own.
    const status = Number(reply.headers.get("x-api-status"));
    if (status === 429) throw new NoFault("limit", bytes.toString());
    if (status >= 500) throw new NoFault("api", bytes.toString());
    if (!reply.ok) throw new Fault(step, bytes.toString());
    return bytes;
  };
  await timed("first_call", () => ask("first_call", ""));
  const sample = await readFile(SAMPLE);
  const pdf = await timed("whole_job", () => ask("whole_job", sample));
  if (pdf.subarray(0, 5).toString() !== "%PDF-") throw new Fault("whole_job", "the result is no PDF");

  const secret = randomBytes(24);
  const at = Math.floor(Date.now() / 1000);
  const good = JSON.stringify({ id: "evt_example", type: "job.succeeded", data: { id: "job_example" } });
  const signature = createHmac("sha256", secret).update(`evt_example.${at}.${good}`).digest("base64");
  const headers = {
    "webhook-id": "evt_example",
    "webhook-timestamp": String(at),
    "webhook-signature": `v1,${signature}`,
  };
  const changed = good.replace("job_example", "job_another");
  await ask("webhook", JSON.stringify({ secret: `whsec_${secret.toString("base64")}`, headers, good, changed }));
} catch (error) {
  if (error instanceof Fault) Object.assign(answer, { outcome: "failed", step: error.step });
  else Object.assign(answer, { outcome: "no_fault", reason: error.reason ?? "setup" });
  answer.error = clean(error.message);
} finally {
  for (const program of running) stop(program);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
await writeFile(given.json, JSON.stringify(answer));
console.log(JSON.stringify(answer));
process.exitCode = { ok: 0, failed: 1, no_fault: 2 }[answer.outcome];
