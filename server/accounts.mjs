// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import {
  DAY,
  FREE_SLOW,
  FREE_STOP,
  iso,
  LEAST_OPENED,
  MB,
  newId,
  newSecret,
  nextNumber,
  now,
  SLOW_FROM,
  STOP_FROM,
  TEAM_STOP,
} from "./basics.mjs";

// Test and live are two worlds: nothing made in one is seen in the other.
export const world = (id, name, credits, test = false) => ({
  id,
  name,
  test,
  credits,
  held: 0,
  jobs: new Map(),
  batches: new Map(),
  fonts: new Map(),
  files: new Map(),
  hooks: new Map(),
  deliveries: [],
  unpaid: new Map(),
  removed: new Map(),
  appStamps: { w: [], r: [] },
  passStamps: { w: [], r: [] },
  limits: {},
  bought: false,
  resent: [],
  up: { day: "" },
  down: { day: "" },
  ran: { day: "", jobs: 0 },
  secret: newSecret(),
  endpoint: newId("ep"),
  stamps: { w: [], r: [] },
});
/** The teams, their keys, and everything they made. begin() makes them anew. */
export let demo;
export let demoTest;
export let fresh;
export const worlds = [];
/** What stands behind `Bearer`, and who that is. */
export const callers = Object.create(null);
// sees: only things marked with this id (an app, or a web page's pass). person: a personal key, or an app of this person. Neither: a team key
export const caller = (a, type, name, more = {}) => ({
  a,
  type,
  id: (type === "app" ? "app_" : "key_") + name,
  name,
  scopes: ["read", "run", "webhooks"],
  cap: null,
  spent: 0,
  held: 0,
  links: true,
  sees: null,
  idem: new Map(),
  stamps: type === "app" ? { w: [], r: [] } : null,
  person: null,
  secret: more.person ? newSecret() : a.secret,
  endpoint: more.person ? newId("ep") : a.endpoint,
  ends: null,
  day: null,
  ...more,
});
export const ended = (k) => !!k.ends && Date.parse(k.ends) <= Date.now();
export const theDay = (t) =>
  new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); // the end somebody chose for a key
// Work nobody paid for is counted in real minutes, for each key, each app sign-in, and all passes of one key together: a page's visitor never slows the owner's server.
export const group = (c) => (c.pass ? `passes of ${c.maker.id}` : c.id);
export const today = () => now().slice(0, 10);
export const yesterday = () => iso(Date.now() - DAY * 1000).slice(0, 10);
export const tallied = (a, g) => {
  const u = a.unpaid.get(g);
  const day = today();
  return u?.day === day ? u : { day, minutes: 0, paid: 0, before: u?.day === yesterday() ? u.paid : 0 };
};
export const counts = (c) => tallied(c.a, group(c));
export const unpaid = (c) => counts(c).minutes;
export const more = (u) => u.paid + u.before;
export const count = (c, minutes, paid) => {
  const u = counts(c);
  c.a.unpaid.set(group(c), { ...u, minutes: u.minutes + minutes, paid: u.paid + (c.a.bought ? paid : 0) });
};
export const slowFrom = (c) => (c.a.bought ? SLOW_FROM : FREE_SLOW) + more(counts(c));
export const stopFrom = (c) => (c.a.bought ? STOP_FROM : FREE_STOP) + more(counts(c));
export const teamTally = (a) => {
  const l = [...a.unpaid.keys()].map((g) => tallied(a, g));
  return {
    minutes: l.reduce((n, u) => n + u.minutes, 0),
    stop: (a.bought ? TEAM_STOP : FREE_STOP) + l.reduce((n, u) => n + more(u), 0),
  };
};
export const teamStops = (a) => {
  const t = teamTally(a);
  return t.minutes >= t.stop;
};
// apps and web pages together get half of the team's number, so they never stop the team's own keys
export const isGuest = (c) => c.type === "app" || !!c.pass;
export const guestMinutes = (a) =>
  [...a.unpaid.keys()].filter((g) => /^(passes of |app_)/.test(g)).reduce((n, g) => n + tallied(a, g).minutes, 0);
export const minutesLeft = (c) => {
  const t = teamTally(c.a);
  return Math.min(stopFrom(c) - unpaid(c), t.stop - t.minutes, isGuest(c) ? t.stop / 2 - guestMinutes(c.a) : Infinity);
};
export const passes = new Map();
// Everything made carries these marks. hidden: a pass deleted it, the team's keys still see the record
export const marks = (c) => ({ by: c.sees, key: (c.maker || c).id, person: c.person, app: c.type === "app" });
// An app and a pass see their own; a key that may not read only what it made itself, its passes included; a personal key what its person started; a team key everything
export const may = (c, x) =>
  x &&
  (c.sees
    ? x.by === c.sees && !x.hidden
    : !c.scopes.includes("read")
      ? x.key === c.id
      : !c.person || x.person === c.person);

// A team or an app that we have stopped: no call, no link to a result, no webhook. What it made and its webhooks stay as they were, for when it is let in again
export const stoppedApps = new Set();
export const stopped = (a, x) => !!a.stopped || stoppedApps.has(x?.by);
export const whichStopped = (a) => (a.stopped ? "account" : "app");

/** Starts again with nothing in it. What was running before ends without a word. */
export const begin = () => {
  for (const a of worlds) {
    for (const j of a.jobs.values()) {
      clearTimeout(j.timer);
      clearTimeout(j.meter);
    }
    for (const d of a.deliveries) clearTimeout(d.timer);
  }
  passes.clear();
  stoppedApps.clear();
  for (const text of Object.keys(callers)) delete callers[text];

  demo = world("acct_demo", "Demo Ltd", 100000);
  demoTest = world("acct_demo", "Demo Ltd", 0, true);
  const small = world("acct_small", "Small Ltd", 3);
  const broke = world("acct_broke", "Broke Ltd", 0);
  const two = world("acct_two", "Two Ltd", 4);
  fresh = world("acct_new", "New Ltd", 250);
  const third = world("acct_third", "Third Ltd", 100);
  const fourth = world("acct_fourth", "Fourth Ltd", 4);
  const quickTest = world("acct_quick", "Quick Ltd", 0, true);
  worlds.splice(0, Infinity, demo, small, broke, two, fresh, third, fourth, demoTest, quickTest);
  demo.bought = demoTest.bought = demo.business = true;
  broke.limits = { stored_files: 5, uploaded_bytes_per_day: 20 * MB, downloaded_bytes_per_day: 4000, passes: 3 };
  two.limits = { downloaded_bytes_per_day: 100 * LEAST_OPENED };
  fresh.limits = { uploaded_bytes_per_day: 30 * MB, queued_jobs: 10 };
  third.limits = { queued_batch_jobs: 40 };
  small.limits = { max_file_size: 20 * MB }; // every number can be another one for one team
  demo.secret = DEMO_SECRET;
  demo.endpoint = "ep_demo0account0of0test";
  Object.assign(callers, {
    nvt_live_eu_demo: caller(demo, "key", "main"),
    nvt_live_eu_read: caller(demo, "key", "reader", { scopes: ["read"] }),
    nvt_live_eu_run: caller(demo, "key", "runner", { scopes: ["run"] }),
    nvt_live_eu_capped: caller(demo, "key", "capped", { cap: 5 }),
    nvt_live_eu_nolinks: caller(demo, "key", "nolinks", { links: false, scopes: ["read", "run"] }),
    nvt_live_eu_spare: caller(demo, "key", "spare"),
    nvt_live_eu_third: caller(third, "key", "third"),
    nvt_live_eu_fourth: caller(fourth, "key", "fourth"),
    nvt_live_eu_small: caller(small, "key", "small"),
    nvt_live_eu_broke: caller(broke, "key", "broke"),
    nvt_live_eu_two: caller(two, "key", "two"),
    nvt_live_eu_new: caller(fresh, "key", "new"),
    nvt_test_eu_demo: caller(demoTest, "key", "test"),
    nvt_test_eu_quick: caller(quickTest, "key", "quick"),
    nvt_test_eu_person: caller(demoTest, "key", "anna_test", { person: "anna" }),
    nvt_live_eu_person: caller(demo, "key", "anna", { person: "anna" }),
    oauth_demo_app: caller(demo, "app", "demo", { name: "Demo App", sees: "app_demo", cap: 1000, person: "anna" }),
    oauth_demo_app_ben: caller(demo, "app", "demo_ben", {
      name: "Demo App",
      sees: "app_demo_ben",
      cap: 1000,
      person: "ben",
    }),
  });
  leftFromBefore();
};
/** The secret of the demo team, the same after every start. Made up, like everything here. */
export const DEMO_SECRET = `whsec_${Buffer.from("demo-secret-for-the-test-server!").toString("base64")}`;

/** What the new account has from before: two webhooks that stay off, and a call that went wrong. */
const leftFromBefore = () => {
  // Two webhooks of the new account that can never be switched on again
  const gone = (id, why, more) =>
    fresh.hooks.set(id, {
      n: nextNumber(),
      id,
      by: null,
      key: "key_gone",
      person: "ben",
      app: false,
      url: "https://example.com/hooks/old",
      events: ["job.succeeded", "job.failed", "job.canceled"],
      tools: null,
      auth: { type: "none" },
      headers: {},
      setter: { type: "key", id: "key_gone", name: "Ben" },
      enabled: false,
      why,
      secret: newSecret(),
      olds: [],
      created: now(),
      badSince: null,
      lost: 0,
      ...more,
    });
  // One call of the new account to an address that a single job named. The key that started this job is switched off since
  fresh.deliveries.unshift({
    n: nextNumber(),
    id: "dlv_key0switched0off",
    event: { id: "evt_key0switched0off", type: "job.succeeded", timestamp: now() },
    j: { id: "job_key0switched0off", by: null, key: "key_gone", person: null, app: false, keyOff: true },
    url: "https://example.com/hooks/one-job",
    status: "failed",
    why: "The key that started this job was switched off.",
    attempts: Array.from({ length: 23 }, () => ({
      sent_at: now(),
      http_status: 500,
      error_message: "Your server answered 500 Internal Server Error.",
      response_text: null,
      duration_seconds: 0.1,
    })),
    tries: 8,
    turn: 0,
    next: null,
    created: now(),
  });
  gone("wh_person0who0left", "person_lost_access", {});
  gone("wh_app0disconnected", "app_disconnected", {
    by: "app_old",
    app: true,
    setter: { type: "app", id: "app_old", name: "Old App" },
  });
};
