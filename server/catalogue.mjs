// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The tools, the formats and what converts into what: made from the kept answers of the API, and from own.json for what
// they do not say.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HERE = join(import.meta.dirname, "api");
const read = (name) => JSON.parse(readFileSync(join(HERE, name), "utf8"));

export const specText = readFileSync(join(HERE, "openapi.json"));
export const spec = JSON.parse(specText);
const own = read("own.json");
const formats = read("formats.json").data;
const optionsOf = read("options.json");

const mime = { ...own.content_types, ...Object.fromEntries(formats.map((one) => [one.name, one.content_type])) };
const isPlayed = (format) => /^(audio|video)\//.test(mime[format] ?? "");

/** pairs.docx.pdf: the options of `convert` that mean something when a docx becomes a pdf. */
const pairs = Object.fromEntries(
  formats.map(({ name, converts_to }) => [
    name,
    Object.fromEntries(
      converts_to.map((to) => [to, optionsOf.from[name].filter((option) => optionsOf.to[to].includes(option))]),
    ),
  ]),
);

const described = readdirSync(join(HERE, "tools")).map((file) => read(join("tools", file)));
const convert = described.find(({ name }) => name === "convert");

export const cat = {
  mime,
  pairs,
  languages: own.languages,
  samples: own.samples,
  comma_text: own.lists_as_text,
  office_pdf: own.office,
  sizes: Object.fromEntries(formats.map(({ name, max_file_size }) => [name, max_file_size])),
  join: {
    from: convert.file_fields.find(({ name }) => name === "files").accepts,
    to: own.several_pictures_become,
  },
  isLong: (from, to) => isPlayed(from) || isPlayed(to),
  most_seconds: own.most_seconds,
};

const wordFor = (table, name, otherwise) =>
  Object.entries(table).find(([, names]) => names.includes(name))?.[0] ?? otherwise;

export const tools = Object.fromEntries(
  read("tools.json").data.map(({ name }) => {
    const tool = described.find((one) => one.name === name);
    const seen = tool.input_schema.properties;
    return [
      name,
      {
        ...tool,
        load: wordFor(own.load, name, "light"),
        gives: wordFor(own.results, name, "pdf"),
        takes: new Set(tool.file_fields.map((field) => field.name)),
        body: { required: tool.input_schema.required, properties: { ...seen, ...tool.settings_schema.properties } },
        shown: (option) => option in seen,
      },
    ];
  }),
);

/** A tool that no package has heard of: it does what `compress-pdf` does, and no list names it. */
Object.defineProperty(tools, "fold-pdf", { value: { ...tools["compress-pdf"], name: "fold-pdf" }, enumerable: false });
