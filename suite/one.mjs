// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Runs one scenario with one client: a server of its own, a folder of its own, a home of its own.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { messageFor } from "../webhooks/sign.mjs";
import { wholeAddress } from "./guard.mjs";
import { judge } from "./judge.mjs";

const ROOT = join(import.meta.dirname, "..");
export const KEY = "nvt_live_eu_demo";
/** A driver is stopped soon after the time that its scenario allows: by then it is red in any case. */
const longest = ({ expect = {} }) => (expect.within_ms ?? 60_000) + 10_000;

export const CLIENTS = {
  node: { runtime: "node", args: ["drivers/node.mjs"] },
  python: { runtime: "python3", args: ["drivers/python.py"] },
  asyncio: { runtime: "python3", args: ["drivers/python.py", "--asyncio"], packages: "python" },
  cli: { runtime: "node", args: ["drivers/cli.mjs"] },
  action: { runtime: "node", args: ["drivers/action.mjs"] },
};

const startServer = (speed, folder) =>
  new Promise((ready, fail) => {
    const child = spawn(process.execPath, [join(folder, "main.mjs"), "0", String(speed)], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let said = "";
    child.stderr.on("data", (text) => {
      said += text;
    });
    child.stdout.on("data", (text) => {
      said += text;
      const address = /^Test server on (\S+)\/v1 /m.exec(said)?.[1];
      if (address) ready({ address: wholeAddress(address), said: () => said, stop: () => child.kill("SIGKILL") });
    });
    child.once("exit", (code) => fail(new Error(`The server ended with ${code}: ${said}`)));
  });

const ask = async (address, method, path, body) => {
  const response = await fetch(address + path, { method, body: body && JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(`${path}: ${answer.error?.message}`);
  return answer;
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A path of a scenario, which never leads out of its folder: outside Linux that would be the disk of a person. */
export const inside = (folder, path) => {
  const whole = resolve(folder, path);
  if (!whole.startsWith(folder + sep)) throw new Error(`"${path}" leads out of the folder of the scenario.`);
  return whole;
};

/** Where a link lies, when what it leads to is in the folder of the scenario too. */
export const linkInside = (folder, path, to) => {
  const link = inside(folder, path);
  const target = resolve(dirname(link), to);
  if (target !== folder) inside(folder, target);
  return link;
};

const write = async (path, text) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
};
const makeFile = (folder, path, words) => write(inside(folder, path), `novitora-test: ${words}\n${path}\n`);

/** The files that a scenario starts with. What a file does stands in its first line, where the server reads it. */
const makeFiles = async (folder, { run = {}, files = {}, many = {}, before = {}, links = {}, sizes = {} }) => {
  const named = [
    run.file,
    ...(run.files ?? []),
    ...(run.jobs ?? []).map((one) => one.file),
    ...Object.values(run.more_files ?? {}),
  ];
  const mine = named.filter((path) => path && !/^(https?:|file_|job_|data:)/.test(path) && !path.endsWith("/"));
  // {"in/{n}.docx": 40} are forty files.
  const numbered = Object.entries(many).flatMap(([path, count]) =>
    Array.from({ length: count }, (_, at) => [path.replaceAll("{n}", at + 1), ""]),
  );
  const all = { ...Object.fromEntries([...mine.map((path) => [path, ""]), ...numbered]), ...files };
  for (const [path, words] of Object.entries(all)) {
    if (words === null) continue; // a file that is not there
    await makeFile(folder, path, words);
  }
  // Holes, not bytes: a file of 4 GB takes no room.
  for (const [path, size] of Object.entries(sizes)) await truncate(inside(folder, path), size);
  for (const [path, text] of Object.entries(before)) await write(inside(folder, path), text);
  for (const [path, to] of Object.entries(links)) await symlink(to, linkInside(folder, path, to));
  return new Set([...Object.keys(all), ...Object.keys(links)]);
};

const filesIn = async (folder) => {
  const found = {};
  // A scenario writes its paths with / on every system.
  const named = (path) => relative(folder, path).replaceAll(sep, "/");
  for (const one of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (one.isDirectory()) continue;
    const path = join(one.parentPath, one.name);
    if (one.isSymbolicLink()) {
      found[named(path)] = { link: true };
      continue;
    }
    // A source of several gigabytes stays on the disk: its size and its first line say enough.
    if ((await stat(path)).size > 512 * 1024 * 1024) {
      const start = Buffer.alloc(200);
      const file = await open(path);
      await file.read(start).finally(() => file.close());
      found[named(path)] = { size: (await stat(path)).size, sha256: null, start: start.toString("latin1") };
      continue;
    }
    const bytes = await readFile(path).catch(() => Buffer.alloc(0));
    found[named(path)] = {
      size: bytes.length,
      sha256: sha256(bytes),
      start: bytes.subarray(0, 200).toString("latin1"),
    };
  }
  return found;
};

/** All that a person could see. In the line of the driver a control character is packed in letters, so what its program said comes as it was too. */
export const everythingSaid = (err, out, answer) => [err, answer?.said, out].filter(Boolean).join("\n");

/** Starts the driver, gives it its line, and waits for the one it writes back. */
const drive = (command, { line, cwd, env, stop, most }) =>
  new Promise((done) => {
    const began = performance.now();
    const child = spawn(command[0], command.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const kill = (signal) => {
      try {
        // The program that the driver has started ends with it. Windows knows no signals, so there it is always by force.
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
        } else process.kill(-child.pid, signal);
      } catch {
        // It has ended already.
      }
    };
    let out = "";
    let err = "";
    child.stdout.on("data", (text) => {
      out += text;
    });
    child.stderr.on("data", (text) => {
      err += text;
    });
    child.stdin.on("error", () => {});
    child.stdin.end(`${JSON.stringify(line)}\n`);
    const timer = setTimeout(() => kill("SIGKILL"), most);
    let ended = false;
    let isForced = false;
    const end = (signal) => {
      // Then nobody can hear a last word from it, and that is no fault. After its time is over it is one.
      isForced = process.platform === "win32";
      kill(signal);
    };
    stop?.(end, () => ended);
    child.once("error", (error) => {
      err += error.message;
    });
    child.once("close", (exit, signal) => {
      ended = true;
      clearTimeout(timer);
      const last = out.trim().split("\n").at(-1) ?? "";
      let answer = null;
      try {
        answer = JSON.parse(last);
      } catch {
        // Killed, or a crash: `said` has what it said.
      }
      done({
        answer,
        exit,
        signal,
        isForced,
        said: everythingSaid(err, out, answer),
        out,
        err,
        ms: Math.round(performance.now() - began),
      });
    });
  });

/** `client` is a name in CLIENTS, `packages` the folder with what a customer gets, `runtime` the program that runs it, `server` the folder of the test server, `told` everything on that says what it does. */
export const runOne = async (
  scenario,
  { client, packages, runtime, server: folderOfServer = join(ROOT, "server"), told },
) => {
  const place = await mkdtemp(join(tmpdir(), "scenario-"));
  const [work, home] = [join(place, "work"), join(place, "home")];
  await Promise.all([mkdir(work), mkdir(home)]);
  const own = CLIENTS[client];
  const folder = join(packages, own.packages ?? client);
  const where = await access(folder).then(
    () => folder,
    () => packages,
  );
  let small = null;
  const server = await startServer(scenario.speed ?? 20, folderOfServer);
  try {
    const given = await makeFiles(work, scenario);
    if (scenario.small_disk) {
      small = await mkdtemp("/small/");
      await symlink(small, inside(work, scenario.small_disk));
      given.add(scenario.small_disk);
    }
    if (scenario.faults?.length) await ask(server.address, "POST", "/_faults", scenario.faults);
    /** "{job}" stands for the job that the first run has started, "{server}" for the address of the test server. */
    const filled = (run = {}, job = "") =>
      JSON.parse(JSON.stringify(run).replaceAll("{job}", job).replaceAll("{server}", server.address));
    const run = filled(scenario.run);
    if (typeof run.message === "string") run.message = messageFor(run.message);
    const line = { id: scenario.id, base_url: server.address, api_key: KEY, run, client: scenario.client };
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      LANG: "C.UTF-8",
      HOME: home,
      USERPROFILE: home,
      TMPDIR: place,
      TEMP: place,
      NOVITORA_PACKAGES: where,
      PYTHONPATH: where,
      PYTHONDONTWRITEBYTECODE: "1",
      NO_PROXY: "127.0.0.1",
      ...scenario.env,
      ...(told ? { NOVITORA_LOG: "debug", NOVITORA_SUITE_TOLD: "1" } : {}),
    };
    const command = [...(runtime ?? own.runtime).split(" "), join(ROOT, own.args[0]), ...own.args.slice(1)];
    const most = longest(scenario);
    const callsSoFar = async () => (await ask(server.address, "GET", "/_journal")).calls;
    /** Ends the program when the server has had its nth call of a kind, or to a path. Those of earlier runs do not count. */
    const stopping = async (stop) => {
      if (!stop) return undefined;
      const before = (await callsSoFar()).length;
      return async (kill, hasEnded) => {
        while (!hasEnded()) {
          const calls = (await callsSoFar()).slice(before);
          if (calls.filter(({ kind, path }) => [kind, path].includes(stop.at)).length >= (stop.nth ?? 1)) {
            await sleep(stop.after_ms ?? 100);
            return kill(stop.signal ?? "SIGKILL");
          }
          await sleep(20);
        }
      };
    };
    /** Files that come while the program runs: {"in/b.docx": 3000} after three seconds. */
    const arriving = Object.entries(scenario.arrive ?? {}).map(async ([path, after]) => {
      given.add(path);
      await sleep(after);
      await makeFile(work, path, "");
    });
    const runs = [await drive(command, { line, cwd: work, env, stop: await stopping(scenario.stop), most })];
    await Promise.all(arriving);
    for (const again of [].concat(scenario.then ?? [])) {
      if (again.wait_ms) await sleep(again.wait_ms);
      // A server that knows nothing of what was, as after months or with another account.
      if (again.reset) await ask(server.address, "POST", "/_reset");
      for (const path of again.remove ?? []) await rm(inside(work, path), { recursive: true, force: true });
      const job = runs[0].answer?.job ?? /\bjob_\w+/.exec(runs[0].out)?.[0] ?? "";
      const next = { ...line, run: { ...run, ...filled(again.run, job) }, client: again.client ?? line.client };
      runs.push(await drive(command, { line: next, cwd: work, env, stop: await stopping(again.stop), most }));
    }
    const journal = await ask(server.address, "GET", "/_journal");
    const files = { ...(await filesIn(work)), ...(small && (await filesIn(small))) };
    const outside = (await readdir(place)).filter(
      (name) => !["work", "home"].includes(name) && !/^(action-|tmp)/.test(name),
    );
    const wrong = judge(scenario.expect ?? {}, {
      client,
      runs,
      journal,
      files,
      given,
      before: scenario.before ?? {},
      scenario,
      outside,
      told,
    });
    const faults = server.said().split("\n").slice(1).join("\n").trim();
    if (faults) wrong.push(`the server itself went wrong: ${faults.slice(0, 500)}`);
    return {
      id: scenario.id,
      client,
      green: wrong.length === 0,
      wrong,
      ms: runs.reduce((sum, { ms }) => sum + ms, 0),
      runs,
      journal,
      files,
    };
  } finally {
    server.stop();
    if (small) await rm(small, { recursive: true, force: true });
    await rm(place, { recursive: true, force: true, maxRetries: 3 });
  }
};
