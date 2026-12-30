// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The numbers and small helpers that every other part uses.
import crypto from "node:crypto";
import { cat } from "./catalogue.mjs";

/** How many times faster than usual time runs. main.mjs sets it, and the address, before the first request. */
export let SPEED = 1;
/** Where this server answers: http://127.0.0.1:<port> */
export let base = "";
export const settle = (address, speed) => {
  base = address;
  SPEED = speed;
};
export const DAY = 86400;
export const MB = 1048576;
export const JOIN = cat.join; // the pictures that convert puts into one PDF or one GIF
export const JOB_FIELDS = [
  "webhook_url",
  "reference",
  "flow",
  "max_credits",
  "expires_in",
  "deliver_to",
  "deliver_headers",
]; // about the job, not about the work
export const LIMITS = {
  max_file_size: 1024 * MB,
  running_jobs: 6,
  running_heavy_jobs: 2,
  running_ai_jobs: 2,
  queued_jobs: 1000,
  queued_heavy_jobs: 100,
  queued_batch_jobs: 10000,
  stored_bytes: 51200 * MB,
  stored_files: 50000,
  uploaded_bytes_per_day: 204800 * MB,
  downloaded_bytes_per_day: 204800 * MB,
  webhooks: 100,
  passes: 10000,
  jobs_per_day: null,
  writes_per_minute: 300,
  reads_per_minute: 1200,
};
export const SLOW_FROM = 100;
export const STOP_FROM = 300;
export const TEAM_STOP = 900;
export const FREE_SLOW = 30;
export const FREE_STOP = 100;
export const LEAST_UNPAID = 5 / 60; // minutes of work nobody paid for, in a day; every bought credit its jobs cost today and yesterday adds one. The lower ones are for a team that never bought any
export const TEST_JOBS = 500;
export const TEST_PICTURES = 20;
export const TEST_SECONDS = 120;
export const TEST_LIMITS = {
  ...LIMITS,
  running_jobs: 2,
  running_heavy_jobs: 1,
  running_ai_jobs: 1,
  stored_bytes: 1024 * MB,
  stored_files: 1000,
  uploaded_bytes_per_day: 5120 * MB,
  downloaded_bytes_per_day: 5120 * MB,
  webhooks: 5,
  passes: 100,
  jobs_per_day: TEST_JOBS,
};
export const TEST_BYTES = 100 * MB;
export const FREE = {
  ...LIMITS,
  ...Object.fromEntries(
    ["stored_bytes", "stored_files", "uploaded_bytes_per_day", "downloaded_bytes_per_day", "webhooks"].map((k) => [
      k,
      LIMITS[k] / 10,
    ]),
  ),
};
export const limitsOf = (a) => ({ ...(a.test ? TEST_LIMITS : a.bought ? LIMITS : FREE), ...a.limits }); // a team that never bought credits may send, keep, download and make with one job a tenth, and has a tenth of the webhooks
export const half = (l) =>
  Object.fromEntries(
    Object.entries(l).map(([k, v]) => [
      k,
      k === "passes" ? 0 : v === null || k === "max_file_size" ? v : Math.floor(v / 2),
    ]),
  ); // all apps of a team together. An app makes no passes
// all passes of a team together get a fifth of most things, and share half of the running jobs with its apps
export const SHARE = { queued_jobs: 200, queued_heavy_jobs: 20 };
export const KIND = { heavy: "heavy", ai: "ai" };
export const FINAL = new Set(["succeeded", "failed", "canceled"]);
export const has = (o, k) => k != null && Object.hasOwn(o, k);
export const mostMade = (a) => (a.bought ? { files: 5000, bytes: 10240 * MB } : { files: 500, bytes: 1024 * MB });
export const LEAST_OPENED = 65536; // each opening of a link counts at least 64 KB

export const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z/, "Z");
export const now = () => iso(Date.now());
/** How long so many seconds last here, in milliseconds: everything that ends by itself ends SPEED times sooner. */
export const lasting = (s) => (s * 1000) / SPEED;
export const later = (s) => iso(Date.now() + lasting(s));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
export const newId = (p) => `${p}_${crypto.randomBytes(18).toString("base64url").replace(/[-_]/g, "x").slice(0, 18)}`;
let serial = 0;
/** Everything made gets the next number: the order of every list. */
export const nextNumber = () => ++serial;
export const newSecret = () => `whsec_${crypto.randomBytes(24).toString("base64")}`;
export const OTHER_NAME = { jpeg: "jpg", tif: "tiff", htm: "html", markdown: "md" };
export const fmt = (s) => {
  s = String(s).trim().toLowerCase().replace(/^\./, "");
  return OTHER_NAME[s] || s;
};
