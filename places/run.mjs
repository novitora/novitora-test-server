#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node places/run.mjs <folder from packages.mjs> [--only bun,3.11] [--list] [--all] [--newest]
//                              [--for node,cli] [--may-be-none]
// Takes the packed packages through the short list of the suite in every place that places.json names. On Linux each place
// is a container without a network; on macOS and Windows it is the machine itself, with the real API blocked as the
// README says, and whatever is not installed there is an error. --only takes the places with one of these words in their name,
// --for only what concerns these packages (node, cli, python, action), --all takes every scenario, and
// --newest the newest images instead of those that places.json pins.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { each, fail, flags, HERE, isGreen, isKnown, places } from "./lib.mjs";

const { rest, options } = flags(process.argv.slice(2), ["only", "for"], ["list", "all", "newest", "may-be-none"]);
if (rest.length !== 1) fail("name the folder that places/packages.mjs has filled");
const folder = resolve(rest[0]);
const installed = JSON.parse(readFileSync(join(folder, "installed.json"), "utf8"));
const linux = process.platform === "linux";
const system = { linux: "Linux", darwin: "macOS", win32: "Windows" }[process.platform];
/** Without the digest a tag is the newest of its kind. Bun and Deno have no tag for that but these. */
const newest = (image) =>
  image
    .replace(/@sha256:.*/, "")
    .replace(/^oven\/bun:.*/, "oven/bun:slim")
    .replace(/^denoland\/deno:.*/, "denoland/deno:latest");
const pinned = (all) =>
  typeof all === "string"
    ? newest(all)
    : Object.fromEntries(Object.entries(all).map(([name, one]) => [name, pinned(one)]));
const images = options.newest ? pinned(places.images) : places.images;

const root = join(HERE, "..");
/** Docker refuses a container that asks for more processors than there are, and a small machine of GitHub has two. */
const processors = Math.min(4, availableParallelism());
const execute = (program, args, seconds) =>
  new Promise((done) => {
    execFile(
      program,
      args,
      { cwd: root, maxBuffer: 1 << 26, timeout: seconds * 1000, killSignal: "SIGKILL" },
      (error, out, err) => done({ code: error ? (error.killed ? "too slow" : (error.code ?? 1)) : 0, out, err }),
    );
  });

/** What runs in a place: the clients that share one folder of packages, and the program that runs their driver. */
const node = (program) => [
  ["node", "node", program],
  ["cli", "cli", program],
];
const python = (set, program) => [["python,asyncio", `python/${set}`, program]];

/** Python in a program that splits into processes: places/forked/ makes the client before the split. */
const installedPythons = installed.python?.pythons ?? [];
const newestPython = installedPythons.at(-1);
const servers = (program) =>
  newestPython
    ? places.servers.map(({ name, how }) => ({
        name: `Python ${newestPython} in ${name}`,
        image: images.python[newestPython],
        work: [["python", `python/${newestPython}-newest`, program, how]],
      }))
    : [];

/** A page or a function without a disk: places/web/ takes it through the same scenarios. */
const web = () =>
  places.web.map(({ name, place, image, bundler }) => ({
    name: bundler ? `a page made by ${name}` : name,
    image: image === "node" ? images.node["26"] : images[image],
    work: [["node", "node", null, place]],
  }));

const onLinux = () => [
  ...Object.entries(images.node).map(([version, image]) => ({ name: `Node.js ${version}`, image, work: node("node") })),
  ...Object.entries(images["node-alpine"]).map(([version, image]) => ({
    name: `Node.js ${version}, Alpine`,
    image,
    alpine: true,
    work: node("node"),
  })),
  { name: "Bun", image: images.bun, work: [["node", "node", "bun"]] },
  { name: "Deno", image: images.deno, work: [["node", "node", "deno run -A"]] },
  // The Action brings no Node.js: GitHub runs it with this one, on a runner and inside of a container.
  { name: "the Action", image: images.node[places.action.node], work: [["action", "action", "node"]] },
  {
    name: "the Action, Alpine",
    image: images["node-alpine"][places.action.node],
    alpine: true,
    work: [["action", "action", "node"]],
  },
  ...installedPythons.flatMap((version) =>
    ["newest", "oldest"].map((set) => ({
      name: `Python ${version}, ${set} dependencies`,
      image: images.python[version],
      work: python(`${version}-${set}`, "python3"),
    })),
  ),
  ...Object.entries(images["python-alpine"])
    .filter(([version]) => installedPythons.includes(version))
    .map(([version, image]) => ({
      name: `Python ${version}, Alpine`,
      image,
      alpine: true,
      work: python(`${version}-alpine-newest`, "python3"),
    })),
  ...servers("python3"),
  ...web(),
];

/** Outside Linux the machine itself is the place, with every Node.js that PLACES_NODES names and every Python that uv finds. */
const onThisMachine = async () => {
  const nodes = JSON.parse(process.env.PLACES_NODES ?? "{}"); // {"24": "/path/to/node"}
  const pythons = await each(installedPythons, 3, async (version) => {
    const { code, out, err } = await execute("uv", ["python", "find", "--no-project", version], 60);
    return { version, program: code === 0 ? out.trim() : null, missing: code === 0 ? null : err.trim() };
  });
  const has = async (program) =>
    (await execute(program, ["--version"], 30)).code === 0 ? null : "it is not installed";
  const { chromium, firefox, webkit } = createRequire(join(HERE, "tools/x.js"))("playwright");
  const browsers = { chromium, firefox, webkit };
  // The suite gives a browser a home of its own, where Playwright would look for it.
  const saysWhere = Boolean(process.env.PLAYWRIGHT_BROWSERS_PATH);
  const ofPage = ({ work: [[, , , place]] }) => {
    const { image } = places.web.find((one) => one.place === place);
    if (image !== "browsers") return null;
    if (!saysWhere) return "PLAYWRIGHT_BROWSERS_PATH does not say where the browsers are";
    return existsSync((browsers[place] ?? chromium).executablePath()) ? null : "its browser is not installed";
  };
  return [
    ...places.node.versions.map((version) => ({
      name: `Node.js ${version}`,
      work: node(nodes[version]),
      missing: nodes[version] ? null : "PLACES_NODES does not say where it is",
    })),
    {
      name: "the Action",
      work: [["action", "action", nodes[places.action.node]]],
      missing: nodes[places.action.node] ? null : "PLACES_NODES does not say where its Node.js is",
    },
    { name: "Bun", work: [["node", "node", "bun"]], missing: await has("bun") },
    { name: "Deno", work: [["node", "node", "deno run -A"]], missing: await has("deno") },
    ...pythons.flatMap(({ version, program, missing }) =>
      ["newest", "oldest"].map((set) => ({
        name: `Python ${version}, ${set} dependencies`,
        work: python(`${version}-${set}`, program),
        missing,
      })),
    ),
    // Windows cannot split a process, and on macOS Celery does not: there each of its processes makes a client of its own.
    ...(system === "Windows" || !pythons.length
      ? []
      : servers(pythons.at(-1).program)
          .filter(({ work: [[, , , how]] }) => how !== "celery")
          .map((one) => ({ ...one, missing: pythons.at(-1).missing }))),
    // Supabase's runtime exists for Linux alone.
    ...web()
      .filter(({ work: [[, , , place]] }) => place !== "supabase")
      .map((one) => ({ ...one, missing: ofPage(one) })),
  ];
};

const words = options.only?.toLowerCase().split(",");
const wanted = options.for?.split(",");
for (const one of wanted ?? [])
  if (!["node", "cli", "python", "action"].includes(one)) fail(`there is no package "${one}"`);
const all = (linux ? onLinux() : await onThisMachine())
  .map((place) => ({
    ...place,
    work: place.work.filter(([, packages]) => !wanted || wanted.includes(packages.split("/")[0])),
  }))
  .filter(({ work }) => work.length);
const chosen = all.filter(({ name }) => !words || words.some((word) => name.toLowerCase().includes(word)));
if (!chosen.length && options["may-be-none"]) {
  console.log("none of these places concerns this package");
  process.exit(0);
}
if (!chosen.length) fail("no place has such a name");
if (options.list) {
  for (const { name } of chosen) console.log(`${name} on ${system}`);
  process.exit(0);
}
for (const { name, image, work, missing } of chosen) {
  if (missing) fail(`${name} cannot be tried here: ${missing}`);
  if (linux && !image) fail(`places.json has no image for ${name}`);
  for (const [, packages] of work)
    if (!existsSync(join(folder, packages))) fail(`${name} needs ${packages}, and that is not in ${folder}`);
}

/** The place with a Node.js for the suite beside it, built once for each pair of images. */
const build = async ({ name, image, alpine }) => {
  const ofSuite = alpine ? images["node-alpine"]["26"] : images.node["26"];
  const mark = createHash("sha256")
    .update(`${image}\n${ofSuite}\n${readFileSync(join(HERE, "Dockerfile"))}`)
    .digest("hex")
    .slice(0, 12);
  const tag = `novitora-place:${mark}`;
  if (!options.newest && (await execute("docker", ["image", "inspect", tag], 30)).code === 0) return tag;
  const { code, err } = await execute(
    "docker",
    [
      "build",
      "-q",
      ...(options.newest ? ["--pull"] : []),
      "-t",
      tag,
      "--build-arg",
      `PLACE=${image}`,
      "--build-arg",
      `SUITE_NODE=${ofSuite}`,
      "-f",
      join(HERE, "Dockerfile"),
      HERE,
    ],
    300,
  );
  return code === 0 ? tag : fail(`the image for ${name} was not built: ${err}`);
};

// Files of many GB take the whole disk and memory of a machine: --all leaves them out unless it runs on GitHub.
const big = process.env.GITHUB_ACTIONS ? [] : ["--not", "more-than-4-gb"];
const suite = (clients, packages, program, inside, serversAt) => {
  const how = [...(options.all && !inside ? big : ["--short"]), "--at-once", inside ? (linux ? "2" : "1") : "4"];
  if (clients === "python" && inside) return ["places/forked/start.mjs", inside, packages, serversAt, program, ...how];
  return inside
    ? ["places/web/start.mjs", inside, packages, ...how]
    : ["suite/run.mjs", "--client", clients, "--packages", packages, "--with", program, ...how];
};
// On a Mac of GitHub several browsers at once take minutes to start, and one takes seconds.
const seconds = options.all ? 900 : linux ? 120 : 240;
const tryPlace = async (place) => {
  const began = performance.now();
  const tag = linux && (await build(place));
  const results = [];
  for (const [clients, packages, program, inside] of place.work) {
    const id = `places-${createHash("sha256").update(`${process.pid} ${place.name} ${clients}`).digest("hex").slice(0, 12)}`;
    const result = linux
      ? await execute(
          "docker",
          [
            "run",
            "--rm",
            "--init",
            "--name",
            id,
            "--network",
            "none",
            "--read-only",
            "--cap-drop",
            "ALL",
            "--security-opt",
            "no-new-privileges",
            "--user",
            process.getuid() ? `${process.getuid()}:${process.getgid() || 65534}` : "65534:65534",
            "--memory",
            "3g",
            "--memory-swap",
            "3g",
            "--cpus",
            String(processors),
            "--pids-limit",
            "2048",
            "--tmpfs",
            "/tmp:exec,mode=1777,size=1g",
            "--shm-size",
            "512m",
            ...(installed.node?.file ? ["-v", `${installed.node.file}:/sdk.tgz:ro`, "-e", "PLACES_SDK=/sdk.tgz"] : []),
            ...(existsSync(join(folder, "python/servers"))
              ? ["-v", `${join(folder, "python/servers")}:/servers:ro`]
              : []),
            "-e",
            "HOME=/tmp",
            "-e",
            "LD_LIBRARY_PATH=/suite-node",
            "-v",
            `${root}:/suite:ro`,
            "-v",
            `${join(folder, packages)}:/packages:ro`,
            "-w",
            "/suite",
            "--entrypoint",
            "/suite-node/node",
            tag,
            ...suite(clients, "/packages", program, inside, "/servers"),
          ],
          seconds,
        )
      : await execute(
          process.execPath,
          suite(clients, join(folder, packages), program, inside, join(folder, "python/servers")),
          seconds,
        );
    if (linux && result.code === "too slow") await execute("docker", ["kill", id], 30);
    results.push({ clients, ...result, ran: Number(/^(\d+) runs in/m.exec(result.out)?.[1] ?? 0) });
  }
  const red = results.filter(({ code, ran }) => code !== 0 || ran === 0);
  const known = red.length > 0 && isKnown(place.name);
  console.log(
    `${red.length ? (known ? "known" : "RED  ") : "ok   "}  ${place.name} on ${system}: ${results.map(({ clients, ran }) => `${clients} ${ran}`).join(", ")} (${Math.round((performance.now() - began) / 1000)} s)`,
  );
  if (!red.length) isGreen(place.name);
  for (const { clients, code, out, err } of known ? [] : red)
    console.log(`     ${clients} ended with ${code}\n${`${out}${err}`.trim().slice(-4000).replace(/^/gm, "     ")}`);
  return known ? "known" : red.length === 0;
};

const green = await each(chosen, linux ? processors : 2, tryPlace);
const reds = chosen.filter((_, index) => !green[index]);
console.log(
  reds.length
    ? `\n${reds.length} of ${chosen.length} places are red: ${reds.map(({ name }) => name).join("; ")}`
    : `\n${chosen.length} places, ${green.filter((one) => one === "known").length} with a known fault, nothing new is red`,
);
process.exit(reds.length ? 1 : 0);
