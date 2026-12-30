// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// What has to be the same in two answers: the status, the names and kinds of all fields, and the values a program acts on.
// Ids, times, sizes, hashes and the words of a message are meant to differ.
const VALUES = new Set(
  "code param retryable docs_url tool test type status credits content_type label page output_count input_count enabled disabled_reason owner events tools reference batch_index options max_credits max_jobs required needs_one_of accepts max_file_size max_run_seconds min_files max_files stage extra_credits unit unit_size scopes returns_files returns_data error_codes converts_to format enum minimum maximum default maxLength".split(
    " ",
  ),
);
const NEVER = new Set(["message", "secret", "examples"]);
/** A job that has not ended yet: how far it is depends on the moment. */
const MOVES = new Set(["status", "started_at", "progress", "run_seconds"]);
/** The name of a file, of a field, and of what a list of the catalogue holds. A key or a person is named as its owner likes. */
const NAMED = /(puts|file_fields|failures)\[\d*\]\.name$|^data\[\d*\]\.name$/;
const HEADERS = [
  "content-type",
  "location",
  "retry-after",
  "idempotent-replayed",
  "content-range",
  "accept-ranges",
  "www-authenticate",
];

const plain = (value) =>
  typeof value === "string"
    ? value
        .replace(/\b(job|file|bat|batch|wh|pass|evt|dlv|req|ep|acct|key)_[A-Za-z0-9]{10,}/g, "$1_…")
        .replace(/^https?:\/\/[^/]+\/(v1\/)?.*/, (link) =>
          link.includes("/docs/")
            ? link
            : `<link ${new URL(link).pathname.split("/").length > 2 ? "to something" : ""}>`,
        )
    : value;
const kindOf = (value) => (value === null ? "null" : Array.isArray(value) ? "list" : typeof value);

/** Every field of a body as one line: "outputs[].size" -> "number". The first of a list is [], the next one [1]. */
const lines = (value, path, into, name) => {
  if (NEVER.has(name)) return;
  const kind = kindOf(value);
  const isOption = /(^|\.)options\./.test(path);
  // What a tool found in a file (`data` of a job) is this file's, so only its kinds count.
  const isFound = path.startsWith("data.");
  if (kind === "list") {
    if ((VALUES.has(name) || isOption) && value.every((one) => typeof one !== "object"))
      into[path] = JSON.stringify(value.map(plain));
    else if (isFound) {
      into[path] = value.length ? "list" : "empty list";
      if (value.length) lines(value[0], `${path}[]`, into);
    } else {
      into[path] = `list of ${value.length}`;
      for (const [at, one] of value.entries()) lines(one, `${path}[${at || ""}]`, into);
    }
  } else if (kind === "object") {
    const moves = ["queued", "running"].includes(value.status);
    into[path || "."] = "object";
    for (const [key, one] of Object.entries(value))
      if (!(moves && MOVES.has(key))) lines(one, path ? `${path}.${key}` : key, into, key);
  } else
    into[path] =
      (VALUES.has(name) && !isFound) || isOption || NAMED.test(path) || path.startsWith("limits.")
        ? JSON.stringify(plain(value))
        : kind;
};

export const shapeOf = ({ status, headers, body }) => {
  const shape = { status: String(status) };
  for (const name of HEADERS) {
    const value = headers.get(name);
    if (value === null) continue;
    shape[`header ${name}`] =
      name === "content-type" ? value.split(";")[0] : name === "accept-ranges" ? value : "there";
  }
  if (body !== undefined) lines(body, "", shape);
  if (body?.content_type || body?.input_schema) shape.name = JSON.stringify(body.name); // a file, or a tool
  return shape;
};

/** What differs: [{ where, api, here }]. */
export const differences = (api, here) =>
  [...new Set([...Object.keys(api), ...Object.keys(here)])]
    .filter((where) => api[where] !== here[where])
    // When a whole part is missing, its fields say nothing new.
    .filter(
      (where, _, all) =>
        !all.some((other) => other !== where && (where.startsWith(`${other}.`) || where.startsWith(`${other}[`))),
    )
    .map((where) => ({ where, api: api[where] ?? "not there", here: here[where] ?? "not there" }));
