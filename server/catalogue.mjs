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
const kept = read("pairs.json");

const mime = { ...own.content_types, ...Object.fromEntries(formats.map((one) => [one.name, one.content_type])) };

const factsOf = ([options, codes, notes, credits, seconds, bytes]) => ({
  options: kept.options[options],
  error_codes: kept.error_codes[codes],
  notes: kept.notes[notes],
  credits,
  max_run_seconds: seconds,
  max_file_size: bytes,
});
/** facts.docx.pdf: what `convert` says about turning a docx into a pdf. */
const facts = Object.fromEntries(
  Object.entries(kept.pairs).map(([from, targets]) => [
    from,
    Object.fromEntries(Object.entries(targets).map(([to, one]) => [to, factsOf(one)])),
  ]),
);
/** pairs.docx.pdf: the options of `convert` that mean something then. */
const pairs = Object.fromEntries(
  Object.entries(facts).map(([from, targets]) => [
    from,
    Object.fromEntries(Object.entries(targets).map(([to, { options }]) => [to, options])),
  ]),
);

const described = readdirSync(join(HERE, "tools")).map((file) => read(join("tools", file)));
const convert = described.find(({ name }) => name === "convert");

export const cat = {
  mime,
  pairs,
  facts,
  unchanged: factsOf(kept.unchanged),
  languages: own.languages,
  spoken: own.spoken_languages,
  spokenByOtherNames: own.spoken_languages_by_other_names,
  waysOn: own.ways_on,
  samples: own.samples,
  samplePages: own.sample_pages,
  sampleTexts: own.sample_texts,
  comma_text: own.lists_as_text,
  codecs: own.codecs,
  audioBitrates: own.audio_bitrates_kbps,
  sizes: Object.fromEntries(formats.map(({ name, max_file_size }) => [name, max_file_size])),
  join: {
    from: convert.file_fields.find(({ name }) => name === "files").accepts,
    to: own.several_pictures_become,
  },
};

const wordFor = (table, name, otherwise) =>
  Object.entries(table).find(([, names]) => names.includes(name))?.[0] ?? otherwise;

/** What the start of a batch may hold. An entry of `jobs` is read like a start of its own, so here it is any object. */
const batchOf = (name) => {
  const { schema } = spec.paths[`/v1/batches/${name}`].post.requestBody.content["application/json"];
  const { properties } = schema.$ref ? spec.components.schemas[schema.$ref.split("/").pop()] : schema;
  return { properties: { ...properties, jobs: { ...properties.jobs, items: { type: "object" } } } };
};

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
        batch: batchOf(name),
        shown: (option) => option in seen,
      },
    ];
  }),
);

/** A tool that no package has heard of: it does what `compress-pdf` does, and no list names it. */
Object.defineProperty(tools, "fold-pdf", { value: { ...tools["compress-pdf"], name: "fold-pdf" }, enumerable: false });
