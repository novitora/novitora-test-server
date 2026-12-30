// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The small real files that a result is made of, one for each format, in results/. They were made once by the real API from
// a text, a table, a picture, a second of sound, a drawing and a cube of our own; results/README.md says how.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HERE = join(import.meta.dirname, "results");
const kept = new Map();
const names = new Map(
  readdirSync(HERE).flatMap((name) => {
    const format = /^example\.([a-z0-9]+)$/.exec(name)?.[1];
    return format ? [[format, name]] : [];
  }),
);

/** The bytes for a result of this format, or null when there is no example. */
export const exampleOf = (format) => {
  if (!names.has(format)) return null;
  if (!kept.has(format)) kept.set(format, readFileSync(join(HERE, names.get(format))));
  return kept.get(format);
};
