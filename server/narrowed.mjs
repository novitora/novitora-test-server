// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// GET /v1/tools/convert with `from_format`, `to` or both: `convert` with only what applies then.
import { cat, tools } from "./catalogue.mjs";
import { Fail } from "./errors.mjs";

const inCode = (names) => names.map((name) => `\`${name}\``);
/** The words of a description that name its formats stand at its end. */
const takes = (text, formats) => text.replace(/ Takes [^.]*\.$/, ` Takes ${inCode(formats).join(", ")}.`);
const pick = (all, names) => Object.fromEntries(Object.entries(all).filter(([name]) => names.has(name)));
const one = (list, only) => list.filter((each) => only.includes(each));

/** The pairs that are left. None is left for a document in the format it has: it comes back as it was. */
const pairsLeft = (from, to) => {
  if (from && !Object.hasOwn(cat.facts, from))
    throw new Fail(
      "unsupported_conversion",
      `We do not read "${from}" files. GET /v1/formats lists what we read.`,
      "from_format",
    );
  const left = (from ? [from] : Object.keys(cat.facts)).flatMap((source) =>
    Object.entries(cat.facts[source])
      .filter(([target]) => !to || target === to)
      .map(([target, facts]) => ({ source, target, facts })),
  );
  if (left.length > 0) return left;
  if (!from)
    throw new Fail("unsupported_conversion", `We cannot make "${to}" files. GET /v1/formats lists what we make.`, "to");
  const targets = Object.keys(cat.facts[from]);
  if (from === to && !targets.includes("zip") && !targets.includes("7z")) return left;
  throw new Fail(
    "unsupported_conversion",
    `We cannot turn ${from} into ${to}. From ${from} you can make: ${targets.slice(0, 12).join(", ")}.`,
    "to",
  );
};

export const convertFor = (from, to) => {
  const { convert } = tools;
  const left = pairsLeft(from, to);
  const facts = left.length > 0 ? left.map((pair) => pair.facts) : [cat.unchanged];
  const pair = from && to ? facts[0] : null;
  const options = new Set(facts.flatMap((each) => each.options));
  const codes = new Set(facts.flatMap((each) => each.error_codes));
  const targets = to ? [to] : [...new Set(left.map(({ target }) => target))];
  const accepts = from ? [from] : convert.accepts.filter((format) => left.some(({ source }) => source === format));

  const { file, files, ...rest } = convert.input_schema.properties;
  const together = { from: one(cat.join.from, accepts), to: one(cat.join.to, targets) };
  const canJoin = together.from.length > 0 && together.to.length > 0;
  const joining = files.description.replace(
    /become one .*?, in/,
    `become one ${inCode(together.to).join(" or one ")}, in`,
  );
  const properties = {
    file: { ...file, description: takes(file.description, accepts) },
    ...(canJoin && { files: { ...files, description: takes(joining, together.from) } }),
    ...pick(rest, new Set(["to", "from_format", "file_name", ...options])),
  };
  properties.to = { ...properties.to, enum: targets };
  if (from) properties.from_format = { ...properties.from_format, examples: [from] };

  const settings = convert.settings_schema;
  const { password, ...others } = settings.properties;
  const [alone, several] = convert.file_fields;
  const field = { ...alone, accepts };
  return {
    ...convert,
    ...(!canJoin && { description: convert.description.replace(/ Give it `file`, or .*$/, ""), max_files: 1 }),
    accepts,
    file_fields: canJoin
      ? [field, { ...several, accepts: together.from }]
      : [{ ...field, min_files: 1, required: true }],
    needs_one_of: canJoin ? convert.needs_one_of : [],
    input_schema: {
      ...convert.input_schema,
      properties,
      required: canJoin ? convert.input_schema.required : ["file", ...convert.input_schema.required],
    },
    settings_schema: { ...settings, properties: options.has("password") ? { password, ...others } : others },
    error_codes: convert.error_codes.filter((code) => codes.has(code)),
    ...(from && { max_file_size: cat.sizes[from] }),
    ...(pair && {
      price: { ...convert.price, credits: pair.credits },
      max_run_seconds: pair.max_run_seconds,
      max_file_size: left.length > 0 ? pair.max_file_size : cat.sizes[from],
      notes: [...convert.notes, ...pair.notes],
    }),
  };
};

/** A tool as the API describes it, without what only this server knows. */
export const about = ({ load, gives, takes: _fields, body, batch, shown, ...said }) => said;
