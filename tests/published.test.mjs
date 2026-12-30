import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { oldest, plan, withOldest } from "../published/plan.mjs";
import { addRun, clean } from "../published/results.mjs";
import { runPlace } from "../published/run.mjs";

const places = JSON.parse(await readFile(new URL("../published/places.json", import.meta.url), "utf8"));
const linux = places.find(({ place }) => place === "linux");

/** The API as far as the plain call sees it: `answers` says what each next start gets, "ok" when nothing is left. */
let server, api, answers, starts;
before(async () => {
  server = createServer((request, response) => {
    const send = (status, body) =>
      response.writeHead(status).end(typeof body === "string" ? body : JSON.stringify(body));
    if (request.method === "POST") {
      starts++;
      const next = answers.shift() ?? "ok";
      if (next === "lost") return request.socket.destroy();
      if (next === "limit") return send(429, { error: { code: "unpaid_limit_reached" } });
      return send(200, { id: "job_1", status: "running" });
    }
    if (request.url.startsWith("/v1/jobs/job_1/content")) return send(200, "%PDF-1.7 and more");
    send(200, { id: "job_1", status: "succeeded" });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => ([answers, starts] = [[], 0]));

const run = (results, options = {}) => {
  const asked = [];
  const attempt = async (what) => {
    asked.push(what);
    return (
      results[what.name]?.shift() ?? { outcome: "ok", step: null, seconds: { install: 1, first_call: 1, whole_job: 1 } }
    );
  };
  return runPlace(linux, { key: "nvt_test_eu_x", api, attempt, newest: async () => "1.7.0", ...options }).then(
    (tries) => ({ tries, asked }),
  );
};
const outcomes = (tries) => tries.map(({ outcome }) => outcome).join(" ");
const failed = () => ({ outcome: "failed", step: "first_call", error: "Cannot find module" });

test("a good hour: one plain call, each package once", async () => {
  const { tries, asked } = await run({});
  assert.equal(outcomes(tries), "ok ok ok ok");
  assert.deepEqual([starts, asked.length], [1, 4]);
});

test("the API does not answer: no package is tried and none is at fault", async () => {
  answers = ["lost"];
  const { tries, asked } = await run({});
  assert.equal(asked.length, 0);
  assert.deepEqual(
    tries.map(({ outcome, reason }) => `${outcome} ${reason}`),
    Array(4).fill("no_fault api"),
  );
});

test("the day's free jobs are used up: no package is at fault", async () => {
  answers = ["limit"];
  assert.deepEqual(
    (await run({})).tries.map(({ reason }) => reason),
    Array(4).fill("limit"),
  );
});

test("a package fails and the API works: the package is at fault, the others go on", async () => {
  const { tries } = await run({ python: [failed()] });
  assert.equal(outcomes(tries), "ok failed ok ok");
  assert.equal(tries[1].step, "first_call");
});

test("the API stops in the middle of a run: no package is at fault", async () => {
  answers = ["ok", "lost"];
  assert.equal(outcomes((await run({ node: [failed()] })).tries), "no_fault ok ok ok");
});

test("once a day a package has to fail twice", async () => {
  assert.equal(outcomes((await run({ node: [failed()] }, { againAfter: 0 })).tries), "ok ok ok ok");
  assert.equal(outcomes((await run({ node: [failed(), failed()] }, { againAfter: 0 })).tries), "failed ok ok ok");
});

test("nothing odd out of a job gets into the public file", () => {
  const odd = {
    package: "node",
    version: "1.7.0\n<script>",
    runtime: "$(id)",
    outcome: "failed",
    step: "rm -rf",
    system: "moon",
    error: "https://novitorafiles.com/d/secret",
    seconds: { install: -1, first_call: "2", whole_job: 6.25 },
  };
  assert.deepEqual(clean([odd], linux, "node"), {
    place: "linux",
    package: "node",
    system: "linux",
    runtime: null,
    version: null,
    outcome: "failed",
    step: "whole_job",
    reason: null,
    seconds: { install: null, first_call: null, whole_job: 6.3 },
  });
  for (const given of [null, {}, [], [null], "x"]) assert.equal(clean(given, linux, "node").reason, "no_machine");
});

test("since when a package works is handed on, and a trial changes nothing", () => {
  const at = (hour) => `2027-01-05T${hour}:00:00.000Z`;
  let file = null;
  const run = (hour, outcome, trial = false) => {
    file = addRun(file, {
      id: Number(hour),
      started: at(hour),
      places: [linux],
      trial,
      read: () => [{ package: "node", outcome }],
    });
    return file.runs[0].tries[0].good_since;
  };
  assert.equal(run("10", "ok"), at("10"));
  assert.equal(run("11", "ok"), at("10"));
  assert.equal(run("12", "no_fault"), at("10"));
  assert.equal(run("13", "failed", true), at("10"));
  assert.equal(run("14", "ok"), at("10"));
  assert.equal(run("15", "failed"), null);
  assert.equal(run("16", "no_fault"), null);
  assert.equal(run("17", "ok"), at("17"));
  assert.equal(run("17", "ok"), at("17"));
});

test("a run replaces itself, and only the newest 80 are kept", () => {
  const add = (before, id) =>
    addRun(before, { id, started: "2027-01-05T10:00:00.000Z", places: [linux], read: () => null });
  let file = null;
  for (let id = 1; id <= 90; id++) file = add(file, id);
  file = add(file, 90);
  assert.deepEqual([file.runs.length, file.runs[0].id, file.runs[1].id], [80, 90, 89]);
});

const past = (started_at, tries) => ({ id: started_at, started_at, tries });
const tried = (place, outcome) =>
  places.find((one) => one.place === place).packages.map((name) => ({ place, package: name, outcome }));
const names = (list) => list.map(({ place }) => place).join(" ");
const DAILY = "windows macos oldest newest bun deno workers";

test("every place is due once a day, from 05:00 UTC on", () => {
  assert.equal(names(plan(places, null, new Date("2027-01-05T04:10:00Z")).due), "");
  assert.equal(names(plan(places, null, new Date("2027-01-05T05:10:00Z")).due), DAILY);
  const done = {
    runs: [
      past(
        "2027-01-05T05:10:00Z",
        DAILY.split(" ").flatMap((place) => tried(place, "ok")),
      ),
    ],
  };
  assert.equal(names(plan(places, done, new Date("2027-01-05T06:10:00Z")).due), "");
  assert.equal(names(plan(places, done, new Date("2027-01-06T05:10:00Z")).due), DAILY);
});

test("a Mac that did not come is asked for three times", () => {
  const others = DAILY.replace("macos ", "")
    .split(" ")
    .flatMap((place) => tried(place, "ok"));
  const runs = [past("2027-01-05T05:10:00Z", [...others, ...tried("macos", "no_fault")])];
  const at = (hour) => names(plan(places, { runs }, new Date(`2027-01-05T0${hour}:10:00Z`)).due);
  assert.equal(at(6), "macos");
  runs.push(
    past("2027-01-05T06:10:00Z", tried("macos", "no_fault")),
    past("2027-01-05T07:10:00Z", tried("macos", "no_fault")),
  );
  assert.equal(at(8), "");
});

test("only the first failure on Linux starts Windows and macOS", () => {
  const now = new Date("2027-01-05T03:10:00Z");
  assert.equal(names(plan(places, null, now).after_failure), "windows macos");
  const runs = [past("2027-01-05T02:10:00Z", tried("linux", "failed"))];
  assert.equal(names(plan(places, { runs }, now).after_failure), "");
});

test("the oldest Node.js and Python are what the published packages say", () => {
  assert.deepEqual([">=22.21", ">=3.10", ">=3.11,<4", ">= 24.1.0 <30"].map(oldest), [
    "22.21",
    "3.10",
    "3.11",
    "24.1.0",
  ]);
  for (const range of [undefined, "", "^22", "*", ">=3.10; rm"]) assert.throws(() => oldest(range));
  const [first, last] = withOldest([{ node: "oldest", python: "3.x" }, { node: "24" }], {
    node: "22.21",
    python: "3.11",
  });
  assert.deepEqual([first, last], [{ node: "22.21", python: "3.x" }, { node: "24" }]);
});

test("a whole day of runs stays under the 500 free test jobs of a team, also when a package is broken all day", () => {
  // stranger/try.mjs starts 2 jobs when all is well and up to 7 when something fails. The plain call is one more, and one
  // more again after a failure, to see whether it is the API.
  const jobs = (place, failing, again = 1) => 1 + 2 * (place.packages.length - failing) + failing * (7 * again + 1);
  const daily = places.filter(({ when }) => when === "day");
  const sum = (failing, again) => daily.reduce((all, place) => all + jobs(place, failing, again), 0);
  const good = 24 * jobs(linux, 0) + sum(0);
  assert.ok(good <= 260, `${good} jobs`);
  // From midnight on: each hour on Linux, and once everywhere else, where a failure is tried a second time.
  const broken = 24 * jobs(linux, 1) + sum(1, 2);
  assert.ok(broken < 500, `${broken} jobs`);
});

test("what a failure started in the night is not done again at five", () => {
  const night = past(
    "2027-01-05T00:20:00Z",
    ["linux", "windows", "macos"].flatMap((place) => tried(place, "failed")),
  );
  const { due, after_failure } = plan(places, { runs: [night] }, new Date("2027-01-05T05:20:00Z"));
  assert.equal(names(due), "oldest newest bun deno workers");
  assert.equal(names(after_failure), names(due));
});

test("a trial of the alarm takes no real try away", () => {
  const trial = {
    ...past(
      "2027-01-05T05:10:00Z",
      ["linux", ...DAILY.split(" ")].flatMap((place) => tried(place, "failed")),
    ),
    trial: true,
  };
  const { due, after_failure } = plan(places, { runs: [trial] }, new Date("2027-01-05T06:10:00Z"));
  assert.deepEqual([names(due), names(after_failure)], [DAILY, DAILY]);
});

test("without Cloudflare's tool nothing is said about the library", async () => {
  const folder = await mkdtemp(join(tmpdir(), "published-test-"));
  const file = join(folder, "try.json");
  const args = [
    "published/worker.mjs",
    "node",
    "1.0.0",
    "--from",
    "npm",
    "--runtime",
    join(folder, "none"),
    "--json",
    file,
  ];
  assert.equal(spawnSync(process.execPath, args, { cwd: new URL("..", import.meta.url) }).status, 2);
  const { outcome, reason } = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual([outcome, reason], ["no_fault", "setup"]);
  await rm(folder, { recursive: true });
});

test("of the runtime only a known name and its number are kept", () => {
  const kept = (runtime) => clean([{ package: "node", outcome: "ok", runtime }], linux, "node").runtime;
  assert.deepEqual(["node 26.13.1", "deno 2.9.8 (stable, release)", "python 3.15.0rc1", "wrangler 4.177.0"].map(kept), [
    "node 26.13.1",
    "deno 2.9.8",
    "python 3.15.0",
    "wrangler 4.177.0",
  ]);
  for (const odd of ["visit 0evil.example.com", "node evil", "evil 1.2.3", null, 7, {}]) assert.equal(kept(odd), null);
});

test("earlier results that cannot be read stop the run instead of being lost", async () => {
  const folder = await mkdtemp(join(tmpdir(), "published-test-"));
  const file = join(folder, "published.json");
  const cwd = new URL("..", import.meta.url);
  const args = ["published/results.mjs", folder, file, "--places", "linux", "--id", "1", "--started", "2027-01-05"];
  const start = (all) => spawnSync(process.execPath, all, { cwd, env: { ...process.env, GITHUB_OUTPUT: "/dev/null" } });
  assert.equal(start(args).status, 0);
  await writeFile(file, '{"format":1,"runs":[');
  assert.notEqual(start(args).status, 0);
  assert.notEqual(start(["published/plan.mjs", file]).status, 0);
  assert.equal(await readFile(file, "utf8"), '{"format":1,"runs":[');
  await rm(folder, { recursive: true });
});

test("single-artifact flat files and multi-artifact folders are both read for the right place", async () => {
  const folder = await mkdtemp(join(tmpdir(), "published-test-"));
  const file = join(folder, "published.json");
  const cwd = new URL("..", import.meta.url);
  const ok = (pkg) => JSON.stringify([{ package: pkg, version: "1.9.0", runtime: "node 24.0.0", outcome: "ok" }]);
  // Single-artifact download puts linux.json directly in the folder, with no linux/ subfolder.
  await writeFile(join(folder, "linux.json"), ok("node"));
  const flat = spawnSync(
    process.execPath,
    ["published/results.mjs", folder, file, "--places", "linux,windows", "--id", "1", "--started", "2027-01-05"],
    { cwd },
  );
  assert.equal(flat.status, 0);
  const afterFlat = JSON.parse(await readFile(file, "utf8")).runs[0].tries;
  assert.equal(afterFlat.find((t) => t.place === "linux" && t.package === "node").outcome, "ok");
  // linux.json must never be misattributed to windows.
  assert.equal(afterFlat.find((t) => t.place === "windows" && t.package === "node").reason, "no_machine");
  await rm(folder, { recursive: true });
});
