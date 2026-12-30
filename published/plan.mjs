// Says which places this run tries besides Linux. Runs every hour, before anything is installed.
//
//   node published/plan.mjs <results.json>   writes `due` and `after_failure` to $GITHUB_OUTPUT, as JSON lists of places
//
// Once a day every place is due, from 05:00 UTC on. GitHub is short of Macs at times, so a place that got no answer
// is tried again an hour later, three times in all.
//
// "oldest" in places.json becomes what the published packages say they need, so a version that drops an old Python
// or Node.js raises no alarm on the day it comes out.
import { existsSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const DAY_BEGINS = 5; // UTC. Before noon GitHub has the most Macs.
const TIMES = 3;
const HOUR = 3_600_000;

export function plan(places, results, now = new Date()) {
  // The trial of the alarm says nothing about what is published.
  const runs = Array.isArray(results?.runs) ? results.runs.filter((run) => !run.trial) : [];
  const midnight = new Date(now).setUTCHours(0, 0, 0, 0);
  const since = (moment) => runs.filter((run) => Date.parse(run.started_at) >= moment);
  const triedAt = (list, place) => list.filter((run) => run.tries.some((one) => one.place === place));
  const answered = (list, { place, packages }) =>
    packages.every((name) =>
      list.some((run) =>
        run.tries.some((one) => one.place === place && one.package === name && one.outcome !== "no_fault"),
      ),
    );

  const daily = places.filter(({ when }) => when === "day");
  // The free test jobs count from midnight too, so what a failure started in the night is not done again at five.
  const today = since(midnight);
  const due =
    now < midnight + DAY_BEGINS * HOUR
      ? []
      : daily.filter((one) => !answered(today, one) && triedAt(today, one.place).length < TIMES);
  // Only the first failure on Linux starts the other systems. A version that stays broken would otherwise use up the
  // day's free test jobs, and then nobody would try the other packages.
  const lately = since(now - 6 * HOUR);
  const failedLately = lately.some((run) => run.tries.some((one) => one.place === "linux" && one.outcome === "failed"));
  const others = failedLately ? [] : daily.filter((one) => one.after_failure && !due.includes(one));
  return { due, after_failure: [...due, ...others] };
}

/** ">=22.21" or ">=3.10,<4" gives "22.21" or "3.10". */
export function oldest(range) {
  const version = /^>=\s*(\d+(?:\.\d+){0,2})(?:[\s,]|$)/.exec(range ?? "")?.[1];
  if (!version) throw new Error(`no oldest version in ${JSON.stringify(range)}`);
  return version;
}

export const withOldest = (list, versions) =>
  list.map((place) => ({
    ...place,
    ...Object.fromEntries(Object.entries(versions).filter(([name]) => place[name] === "oldest")),
  }));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const places = JSON.parse(await readFile(new URL("places.json", import.meta.url), "utf8"));
  const results = existsSync(process.argv[2]) ? JSON.parse(await readFile(process.argv[2], "utf8")) : null;
  const ask = async (address) => (await fetch(address, { signal: AbortSignal.timeout(30_000) })).json();
  const planned = plan(places, results);
  let versions = {};
  if (planned.due.some(({ place }) => place === "oldest")) {
    try {
      versions = {
        node: oldest((await ask("https://registry.npmjs.org/@novitora%2fsdk/latest")).engines?.node),
        python: oldest((await ask("https://pypi.org/pypi/novitora/json")).info?.requires_python),
      };
    } catch (error) {
      // A registry that does not answer must not stop the hour on Linux. The next run asks for this place again.
      console.log(`The oldest versions are not known: ${error.message}`);
      for (const list of Object.values(planned))
        list.splice(0, list.length, ...list.filter(({ place }) => place !== "oldest"));
    }
  }
  const lines = Object.entries(planned).map(
    ([name, list]) => `${name}=${JSON.stringify(withOldest(list, versions))}\n`,
  );
  await appendFile(process.env.GITHUB_OUTPUT ?? "/dev/stdout", lines.join(""));
}
