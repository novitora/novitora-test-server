// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// What the programs in this folder share: the list, the flags, and how something runs in a place. It has no usage of its own.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { nothingElse } from "../suite/guard.mjs";

export const HERE = fileURLToPath(new URL(".", import.meta.url));
/** The one list of what we support. The tests read it, and the READMEs are written from it. */
export const places = JSON.parse(readFileSync(new URL("places.json", import.meta.url), "utf8"));
/** A key that only the test server knows. No real key ever comes near this folder. */
export const KEY = "nvt_live_eu_demo";

const knownRed = JSON.parse(readFileSync(new URL("known-red.json", import.meta.url), "utf8"));
const seen = new Set();
/**
 * Whether what is called `name` may be red: it stands in known-red.json, and nobody asked for packages without a fault.
 * PLACES_STRICT does that, for all of them with 1, and for one with its name: a package that is about to go out has no
 * known faults, and does not wait for those of the others. `whose` is the package that `name` speaks of.
 */
export const isKnown = (name, whose) => {
  const strict = process.env.PLACES_STRICT;
  return Object.hasOwn(knownRed, name) && !(strict && (!whose || strict === "1" || strict === whose));
};
/** Says once when something that stands in known-red.json has become green. */
export const isGreen = (name) => {
  if (Object.hasOwn(knownRed, name) && !seen.has(name))
    console.log(`       ${name} is green now: take it out of known-red.json`);
  seen.add(name);
};

export const fail = (message) => {
  console.error(`places: ${message}`);
  process.exit(1);
};

/** `--name value` for the names that take one, `--name` for the others, and what stands without a name. */
export const flags = (args, withValue = [], without = []) => {
  const rest = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith("--") ? args[i].slice(2) : null;
    if (name === null) rest.push(args[i]);
    else if (withValue.includes(name)) options[name] = args[++i] ?? fail(`--${name} needs a value`);
    else if (without.includes(name)) options[name] = true;
    else fail(`nobody knows --${name}`);
  }
  return { rest, options };
};

/** `work` on each of `items`, a few at a time, so that a busy machine stays usable. */
export const each = async (items, limit, work) => {
  const queue = [...items.entries()];
  const results = new Array(queue.length);
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await work(next[1]);
    }),
  );
  return results;
};

const execute = (program, args, { cwd, env, input, seconds }) =>
  new Promise((done) => {
    const child = execFile(
      program,
      args,
      { cwd, env, maxBuffer: 1 << 26, timeout: seconds * 1000, killSignal: "SIGKILL" },
      (error, out, err) => done({ code: error ? (error.killed ? "too slow" : (error.code ?? 1)) : 0, out, err }),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

const TEST_SERVER = { command: ["node", join(HERE, "../server/main.mjs")], folder: join(HERE, "..") };
const SPEED = 20; // times faster than the real API
const PORT = 18787;

/**
 * Starts a test server and returns a room around it. `room.run(image, command, …)` runs a command that can reach this
 * server and nothing else. On Linux that is a container which shares the network of the server's container, and that has
 * none but its own: no test can ever reach the real API. macOS and Windows have no such container. There the command
 * runs on the machine itself, and no room opens there before our real addresses are blocked. One room at a time there.
 */
export const openRoom = async ({ folders = [], speed = SPEED, server = TEST_SERVER } = {}) => {
  const address = `http://127.0.0.1:${PORT}`;
  const mounts = [...new Set([HERE, ...folders])];
  if (process.platform !== "linux") {
    await nothingElse().catch((error) => fail(error.message));
    const child = spawn(process.execPath, [...server.command.slice(1), String(PORT), String(speed)], {
      cwd: server.folder,
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.once("exit", (code) => code && fail(`the test server ended with ${code}`));
    const run = (_image, [program, ...args], { cwd, env = {}, input = "", seconds = 60 } = {}) => {
      const path = [dirname(process.execPath), process.env.PATH].join(delimiter);
      const system = Object.fromEntries(
        ["SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE", "PATHEXT", "ComSpec"].flatMap((one) =>
          process.env[one] ? [[one, process.env[one]]] : [],
        ),
      );
      return execute(program === "node" ? process.execPath : program, args, {
        cwd,
        env: { ...system, PATH: path, ...env },
        input,
        seconds,
      });
    };
    const room = {
      address,
      run,
      close: () =>
        new Promise((done) => {
          child.removeAllListeners("exit");
          child.once("exit", done);
          child.kill();
        }),
    };
    await room
      .run("", ["node", join(HERE, "wait.mjs"), address], { seconds: 30 })
      .then(({ code, err }) => code === 0 || fail(`the test server does not answer: ${err}`));
    return room;
  }
  const name = `places-${randomBytes(5).toString("hex")}`;
  const docker = (args, more = {}) => execute("docker", args, { env: process.env, input: "", seconds: 60, ...more });
  const user = ["--user", `${process.getuid()}:${process.getgid()}`];
  const inside = (list, mode) => list.flatMap((one) => ["-v", `${one}:${one}${mode}`]);
  const started = await docker([
    "run",
    "-d",
    "--rm",
    "--name",
    name,
    "--network",
    "none",
    "--memory",
    "3g",
    "--memory-swap",
    "3g",
    "--cpus",
    "2",
    ...user,
    ...inside([server.folder], ":ro"),
    // An end of its own: whoever kills this program leaves no server behind for long.
    "-w",
    server.folder,
    places.images.node["26"],
    "timeout",
    "900",
    ...server.command,
    String(PORT),
    String(speed),
  ]);
  if (started.code !== 0) fail(`the test server does not start: ${started.err}`);
  const close = () => docker(["kill", name]);
  const run = (image, command, { cwd, env = {}, input = "", seconds = 60, write = [], memory = "2g" } = {}) => {
    const mine = `${name}-${randomBytes(4).toString("hex")}`;
    return docker(
      [
        "run",
        "--rm",
        "-i",
        "--name",
        mine,
        "--network",
        `container:${name}`,
        "--memory",
        memory,
        "--memory-swap",
        memory,
        "--cpus",
        "2",
        ...user,
        "--init",
        ...inside(
          mounts.filter((one) => !write.includes(one)),
          ":ro",
        ),
        ...inside(write, ""),
        "--tmpfs",
        "/tmp:exec,mode=1777",
        ...(cwd ? ["-w", cwd] : []),
        ...Object.entries({ HOME: "/tmp", ...env }).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
        "--entrypoint",
        command[0],
        image,
        ...command.slice(1),
      ],
      { input, seconds },
    ).then(async (result) => {
      if (result.code === "too slow") await docker(["kill", mine]);
      return result;
    });
  };
  const ready = await run(places.images.node["26"], ["node", join(HERE, "wait.mjs"), address], { seconds: 40 });
  if (ready.code !== 0) {
    const { err, out } = await docker(["logs", name]);
    await close();
    fail(`the test server does not answer: ${ready.err}${out}${err}`);
  }
  return { address, run, close };
};
