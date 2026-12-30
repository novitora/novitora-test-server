// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The suite never talks to the real API. A whole address of this machine is the only one that is taken. On Linux
// nothing else can be reached where the suite runs; on macOS and Windows at least the real API cannot.
import { lookup } from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

/** Three addresses of the real API. Outside Linux they have to be blocked before anything starts. */
export const OURS = ["api.novitora.com", "upload.novitora.com", "novitorafiles.com"];

const HERE = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/;

/** The address when it is whole. Half of one becomes the real API in some client, so it ends everything. */
export const wholeAddress = (address) => {
  if (HERE.test(address) && Number(HERE.exec(address)[1]) < 65536) return address;
  throw new Error(
    `The suite takes a whole address of this machine, http://127.0.0.1:<port>, and not ${JSON.stringify(address)}.`,
  );
};

const linuxCanReach = () => {
  const others = Object.entries(networkInterfaces()).filter(([, all]) => all.some(({ internal }) => !internal));
  if (others.length) return `the network ${others.map(([name]) => name).join(", ")}`;
  const routes = (file, skip, device) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .slice(skip)
          .filter((line) => line.trim() && device(line.trim().split(/\s+/)) !== "lo")
      : [];
  const found = [
    ...routes("/proc/net/route", 1, (words) => words[0]),
    ...routes("/proc/net/ipv6_route", 0, (words) => words.at(-1)),
  ];
  return found.length ? "a route that leads out" : null;
};

const isBlocked = async (name) => {
  const all = await lookup(name, { all: true }).catch(() => []);
  return all.length > 0 && all.every(({ address }) => /^(127\.|0\.0\.0\.0$|::1$|::$)/.test(address));
};

/** Throws when something other than this machine can be reached. */
export const nothingElse = async () => {
  if (process.platform === "linux") {
    const reached = linuxCanReach();
    if (reached)
      throw new Error(
        `The suite does not run where it could reach something: there is ${reached}. Start it with: node suite/start.mjs`,
      );
    return;
  }
  for (const name of OURS)
    if (!(await isBlocked(name)))
      throw new Error(`The suite does not run while ${name} can be reached. Block it first: the README says how.`);
};
