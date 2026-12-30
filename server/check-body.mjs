// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import { fmt, has } from "./basics.mjs";
import { cat } from "./catalogue.mjs";
import { address, Fail, near } from "./errors.mjs";

export function clean(schema, body, who, { keepEmpty = false, takes = new Set(), some = [] } = {}) {
  const out = {};
  const names = Object.keys(schema.properties);
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Fail("invalid_request", "Send a JSON object.");
  for (let [k, v] of Object.entries(body)) {
    if (v === null || v === "") continue; // empty means "not given"
    const s = has(schema.properties, k) ? schema.properties[k] : null;
    const bad = (why) => {
      throw new Fail("invalid_option", `"${k}" ${why}`, k);
    };
    if (!s) throw new Fail("unknown_option", `${who} has no option "${k}".${near(k, names)}`, k);
    const type = Array.isArray(s.type) ? s.type[0] : s.type;
    if (type === "integer" || type === "number") {
      if (typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) v = +v;
      if (typeof v !== "number" || (type === "integer" && !Number.isInteger(v)))
        bad(`must be a ${type === "integer" ? "whole " : ""}number.`);
      if (v < (s.minimum ?? -Infinity) || v > (s.maximum ?? Infinity))
        bad(s.maximum == null ? `must be at least ${s.minimum}.` : `must be ${s.minimum ?? ""} to ${s.maximum}.`);
    } else if (type === "boolean") {
      if (typeof v === "string")
        v = new Map([
          ["true", true],
          ["on", true],
          ["yes", true],
          ["1", true],
          ["false", false],
          ["off", false],
          ["no", false],
          ["0", false],
        ]).get(v.trim().toLowerCase());
      if (typeof v !== "boolean") bad("must be true or false.");
    } else if (type === "array") {
      if (typeof v === "string") {
        try {
          v = JSON.parse(v);
        } catch {
          v = v.split(k === "files" ? /[\n,]\s*(?=https?:|file_|job_|data:)/ : /[\n,]\s*/).map((x) => x.trim());
        }
      }
      v = (Array.isArray(v) ? v : [v]).filter((x) => x !== null && x !== "");
      const known = (s.items?.enum || []).filter(Boolean);
      if (known.length)
        for (const x of v) if (!known.includes(x)) bad(`has a value we do not know: "${x}". Use: ${known.join(", ")}.`);
      if (v.length < (s.minItems ?? 0))
        bad(
          k === "events"
            ? 'cannot be an empty list. To stop the calls, send "enabled": false.'
            : `needs at least ${s.minItems}.`,
        );
      if (v.length > (s.maxItems ?? Infinity)) bad(`takes at most ${s.maxItems}.`);
      if (!v.length && !keepEmpty) continue;
    } else if (type === "object") {
      if (typeof v === "string")
        try {
          v = JSON.parse(v);
        } catch {
          bad("must be a JSON object.");
        }
      if (!v || typeof v !== "object" || Array.isArray(v)) bad("must be a JSON object.");
      if (Object.keys(v).length > (s.maxProperties ?? Infinity)) bad(`takes at most ${s.maxProperties}.`);
    } else if (!(Buffer.isBuffer(v?.bytes) && takes.has(k))) {
      if (Array.isArray(v) && cat.comma_text.includes(k)) v = v.join(",");
      if (typeof v === "number") v = String(v);
      if (typeof v !== "string") bad("must be text.");
      if (k === "to" || k === "from_format") v = fmt(v);
      if (takes.has(k) || s.format === "uri") v = v.trim();
      if (v.length > (s.maxLength ?? Infinity)) bad(`is longer than ${s.maxLength} characters.`);
      if (s.format === "password" && Buffer.byteLength(v) > s.maxLength) bad(`is longer than ${s.maxLength} bytes.`);
      if (v.length < (s.minLength ?? 0)) bad(`needs at least ${s.minLength} characters.`);
      if (s.pattern && !new RegExp(s.pattern).test(v))
        bad(`is not written the right way. Example: ${s.examples?.[0] ?? "#FFFFFF"}`);
      if (k === "language") {
        const l = v.split(",").map((x) => x.trim());
        const odd = l.find((x) => !cat.languages.includes(x.toLowerCase().split("-")[0]));
        if (odd) bad(`has a language we do not read: "${odd}". Use: ${cat.languages.join(", ")}.`);
        if (l.length > 3) bad("takes at most 3 languages.");
      }
      if (s.format === "uri" && (!address(v) || address(v).username || address(v).password))
        bad("must be a full address that starts with https://, without a name and password in it.");
    }
    if (s.enum && !s.enum.includes(v))
      bad(
        `cannot be "${v}".${s.enum.length < 15 ? ` Use one of: ${s.enum.filter((x) => x !== null).join(", ")}.` : near(String(v), s.enum)}`,
      );
    out[k] = v;
  }
  for (const r of schema.required || []) if (!(r in out)) throw new Fail("missing_option", `${who} needs "${r}".`, r);
  if (
    some.length &&
    !some.some((o) => o in out && out[o] !== false && out[o] !== schema.properties[o].default && String(out[o]).length)
  )
    throw who === "protect-pdf" && out.allow
      ? new Fail(
          "missing_option",
          '"allow" needs "edit_password": without one, anybody could lift the limits.',
          "edit_password",
        )
      : some.length === 1
        ? new Fail("missing_option", `${who} needs "${some[0]}".`, some[0])
        : who === "convert"
          ? new Fail("missing_option", 'convert needs "file", or "files" for several pictures.', "file")
          : new Fail(
              "missing_option",
              `${who} has nothing to do. Send at least one of: ${some.join(", ")}.${who === "protect-pdf" ? ' Send open_password to lock the file; "password" only opens a file that is locked already.' : ""}`,
              some[0],
            );
  return out;
}
