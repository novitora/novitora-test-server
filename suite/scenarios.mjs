// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The scenarios, and which client can do which.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
export const GROUPS = ["money", "time", "files", "attacks", "webhooks", "growing", "folders"];
const read = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
export const cannot = read("drivers/cannot.json");

let all;
export const scenarios = () => {
  all ??= GROUPS.flatMap((group) => read(`scenarios/${group}.json`).map((one) => ({ ...one, group })));
  return all;
};

/** Why a client is not taken through a scenario; null when it is. */
export const whyNot = ({ needs = [], only, id }, client) => {
  if (only && !only.includes(client)) return `it is about ${only.join(" and ")} alone`;
  const { can_not: list = {}, not_these: some = {} } = cannot[client] ?? {};
  if (some[id]) return some[id];
  for (const need of needs) if (list[need]) return list[need];
  if (needs.includes("a small disk") && !existsSync("/small"))
    return "there is no small disk here (suite/start.mjs has one)";
  return null;
};
