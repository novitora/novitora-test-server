// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The only way out of this server. It fetches links, calls webhooks and puts results into a storage as the API does, but
// only on this machine: whoever it is told to call, nothing ever leaves the computer.
import { ways } from "./ways.mjs";

const ON_THIS_MACHINE = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A name without a dot: no address on the internet has one, but every service beside a container does. */
const IN_A_CONTAINERS_NETWORK = /^([a-z0-9][a-z0-9_-]*|host\.docker\.internal)$/i;

export const isOnThisMachine = (address) => {
  const { hostname } = new URL(address);
  return ON_THIS_MACHINE.has(hostname) || (ways.isInContainer && IN_A_CONTAINERS_NETWORK.test(hostname));
};
/** The same address, seen from where this server runs. */
const seenFromHere = (address) => {
  const url = new URL(address);
  if (ways.localhost && ON_THIS_MACHINE.has(url.hostname)) url.hostname = ways.localhost;
  return url;
};

export const callOut = async (address, init) => {
  if (!isOnThisMachine(address)) throw new Error("This server calls nobody outside this machine.");
  // A redirect is never followed here: it could lead away.
  return fetch(seenFromHere(address), { ...init, redirect: "manual" });
};
