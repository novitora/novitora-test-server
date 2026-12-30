// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The only way out of this server. It fetches links, calls webhooks and puts results into a storage as the API does, but
// only on this machine: whoever it is told to call, nothing ever leaves the computer.
const ON_THIS_MACHINE = new Set(["127.0.0.1", "localhost", "[::1]"]);

export const isOnThisMachine = (address) => ON_THIS_MACHINE.has(new URL(address).hostname);

export const callOut = async (address, init) => {
  if (!isOnThisMachine(address)) throw new Error("This server calls nobody outside this machine.");
  // A redirect is never followed here: it could lead away.
  return fetch(address, { ...init, redirect: "manual" });
};
