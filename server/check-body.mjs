// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import { fmt, has } from "./basics.mjs";
import { cat } from "./catalogue.mjs";
import { address, Fail, near } from "./errors.mjs";

/** A file that is no file is refused by its name, before anything else is looked at. */
const oneFile = (value, place) => {
  if (value?.bytes && Buffer.isBuffer(value.bytes)) return;
  if (typeof value !== "string")
    throw new Fail(
      "invalid_option",
      `"${place}" must be one file: a link, the id of a file or a job, \`data:…\`, or the file itself in a form.`,
      place,
    );
  const text = value.trim();
  if (/^data:/i.test(text)) {
    const [, words, bytes] = /^data:([^,]*),(.*)$/s.exec(text) ?? [];
    if (
      !/;base64$/i.test(words ?? "") ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(bytes) ||
      bytes.replace(/=+$/, "").length % 4 === 1
    )
      throw new Fail(
        "invalid_option",
        `"${place}" starts like data:… but is not written as data:<type>;base64,<the bytes in base64>.`,
        place,
      );
  } else if (!/^(https?:|file_|job_)/i.test(text))
    throw new Fail("invalid_option", `"${place}" must be a link (https://…), file_…, job_… or data:….`, place);
};

/** Some tools have nothing to do without one of these options. `false` and a default say nothing: forms send every field. */
export const needsOneOf = ({ properties }, values, who, oneOf) => {
  const isSet = (name) => Object.hasOwn(values, name) && values[name] !== (properties[name].default ?? false);
  if (!oneOf.length || oneOf.some(isSet)) return;
  const says = (sentence) => new Fail("missing_option", `${who} ${sentence}`, oneOf[0]);
  if (oneOf.length === 1) throw says(`needs "${oneOf[0]}".`);
  if (oneOf.includes("files")) throw says('needs "file", or "files" for several pictures.');
  if (oneOf.includes("file")) throw says(`needs ${oneOf.map((name) => `"${name}"`).join(" or ")}.`);
  throw says(`has nothing to do. Send at least one of: ${oneOf.join(", ")}.`);
};

export function clean(schema, body, who, { keepEmpty = false, takes = new Set() } = {}) {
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
          v = v.trimStart().startsWith("[") ? JSON.parse(v) : null;
        } catch {
          v = null;
        }
        v ??= body[k].split(k === "files" ? /[\n,]\s*(?=https?:|file_|job_|data:)/ : /[\n,]\s*/).map((x) => x.trim());
      }
      if (Buffer.isBuffer(v?.bytes)) v = [v];
      if (!Array.isArray(v)) bad("must be a list.");
      v = v.filter((x) => x !== null && x !== "");
      if (s.items?.type === "object")
        for (const [at, x] of v.entries())
          if (typeof x !== "object" || Array.isArray(x))
            throw new Fail("invalid_option", `"${k}[${at}]" must be a JSON object.`, `${k}[${at}]`);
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
      if (takes.has(k))
        v = v.map((x, at) => {
          oneFile(x, `${k}[${at}]`);
          return typeof x === "string" ? x.trim() : x;
        });
    } else if (type === "object") {
      if (typeof v === "string")
        try {
          v = JSON.parse(v);
        } catch {
          bad("must be a JSON object.");
        }
      if (!v || typeof v !== "object" || Array.isArray(v)) bad("must be a JSON object.");
      if (Object.keys(v).length > (s.maxProperties ?? Infinity)) bad(`takes at most ${s.maxProperties}.`);
      const longest = s.additionalProperties?.maxLength;
      if (longest && Object.values(v).some((x) => typeof x !== "string" || x.length > longest))
        bad(`may hold only texts, each of at most ${longest} characters.`);
    } else if (!(Buffer.isBuffer(v?.bytes) && takes.has(k))) {
      if (Array.isArray(v) && cat.comma_text.includes(k)) v = v.join(",");
      if (typeof v === "number") v = String(v);
      if (takes.has(k)) oneFile(v, k);
      if (typeof v !== "string") bad("must be text.");
      if (k === "to" || k === "from_format") v = fmt(v);
      if (takes.has(k) || s.format === "uri") v = v.trim();
      if (v.length > (s.maxLength ?? Infinity)) bad(`is longer than ${s.maxLength} characters.`);
      if (s.format === "password" && Buffer.byteLength(v) > s.maxLength) bad(`is longer than ${s.maxLength} bytes.`);
      if (v.length < (s.minLength ?? 0)) bad(`needs at least ${s.minLength} characters.`);
      if (s.pattern && !new RegExp(s.pattern).test(v))
        bad(`is not written the right way. Example: ${s.examples?.[0] ?? "#FFFFFF"}`);
      if (k === "language") {
        if (who === "transcribe") {
          const [spoken] = v.trim().toLowerCase().split("-");
          if (!cat.spoken.includes(spoken) && !cat.spokenByOtherNames.includes(spoken))
            bad(`is a language we do not know: "${v.trim()}". Use one of: ${cat.spoken.join(", ")}.`);
          out[k] = v;
          continue;
        }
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
  for (const r of schema.required || [])
    if (!(r in out)) {
      const { examples, enum: values } = schema.properties[r] ?? {};
      const example = examples?.[0] ?? values?.find((value) => value === "pdf") ?? values?.[0];
      const such = example === undefined ? "" : `, for example ${JSON.stringify(example)}`;
      throw new Fail("missing_option", `${who} needs "${r}"${such}.`, r);
    }
  return out;
}
