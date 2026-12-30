// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// How this server behaves beyond what the API does. The shared tests need it one way, a customer's own tests another:
// listen() sets it once, before the first request.
export const ways = {
  /** Words in the name of a file decide what happens to it: "locked.pdf" wants a password, "report-90s.mp4" is long. */
  isLedByNames: true,
  /** A link to another machine is an error. Otherwise it counts as a file with that name, and nothing is fetched. */
  refusesLinks: true,
  /** So many calls a minute, as at the API. */
  countsCalls: true,
  /** The journal shows the key that a call came with, so a scenario can see that it goes nowhere else. */
  keepsKeys: true,
  /** Every job gives a small file that opens, in place of a line of text. */
  givesRealFiles: false,
  /**
   * In a container it has a name, such as "novitora", and so has the program it calls. Then its links lead to the name it
   * was called by, and the names of a container's own network count as this machine.
   */
  isInContainer: false,
  /** What "localhost" in the address of a webhook means. In a container that is the computer around it. */
  localhost: null,
};

/** How a program's own tests need it: quick, with files that open, and without the traps for clients. */
export const FOR_PROGRAMS = {
  speed: 20,
  isLedByNames: false,
  refusesLinks: false,
  countsCalls: false,
  keepsKeys: false,
  givesRealFiles: true,
};
