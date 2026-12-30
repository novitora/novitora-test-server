// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// What the options of a start say against one another, as the API says it. Each alone is right by now: check-body.mjs has
// read it. What only the file can tell is in jobs.mjs.
import { cat } from "./catalogue.mjs";
import { Fail } from "./errors.mjs";

/** What a `copy` of the picture cannot do: each of these draws every frame anew. */
const DRAWS_ANEW = [
  ...["width", "height", "short_side", "start_seconds", "end_seconds", "speed", "crop_x", "crop_y", "crop_width"],
  ...["crop_height", "fit", "rotate", "flip", "max_bytes", "video_bitrate_kbps"],
];
/** What a picture of a page has no use for. */
const OF_PAPER = ["page_size", "landscape", "page_header", "page_footer"];
const DETAILS = ["title", "author", "description", "copyright", "taken_at", "latitude", "longitude"];
const ONE_LINE = ["title", "author", "copyright"];

const cleared = ({ clear = "" }) =>
  clear
    .split(",")
    .map((detail) => detail.trim())
    .filter(Boolean);
const isSet = (options, detail) => options[detail === "location" ? "latitude" : detail] !== undefined;
const isRealTime = (text) => {
  const [, day, time, zone] =
    /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?)(?:\.\d+)?(Z|[+-]\d\d:?\d\d)?$/i.exec(text) ?? [];
  if (!day || !zone || +day.slice(0, 4) < 1904 || +day.slice(0, 4) > 2199) return false;
  const at = new Date(`${day}T${time}Z`);
  return !Number.isNaN(+at) && at.toISOString().startsWith(day) && (zone === "Z" || /^[+-](0\d|1[0-4])/.test(zone));
};

/** The first letter of a watermark that is of no alphabet we can draw. */
const undrawable = ({ text = "" }) =>
  [...text].find(
    (letter) => /\p{L}/u.test(letter) && !/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(letter),
  );

const SHORT_SIDE_ALONE = {
  broken: ({ short_side, width, height }) => short_side && (width || height),
  param: "short_side",
  says: '"short_side" does not go together with "width" or "height".',
};
const SIZE_BEFORE_QUALITY = {
  broken: ({ max_bytes, quality }) => max_bytes && quality,
  param: "quality",
  says: '"max_bytes" decides how good the video can look. Leave "quality" out.',
};
const END_AFTER_START = {
  broken: ({ start_seconds = 0, end_seconds }) => end_seconds <= start_seconds,
  param: "end_seconds",
  says: '"end_seconds" must be after "start_seconds".',
};

// `broken` gets the options that differ from their defaults, the fields with files, and whether a test key asks. `param`
// and `says` are texts, or make one of the options.
const RULES = {
  convert: [
    {
      broken: ({ file, files }) => file && files,
      param: "files",
      says: '"file" does not go together with "files". Send one file in "file", or several pictures in "files".',
    },
    {
      broken: ({ frame_seconds, files }) => frame_seconds && !files,
      code: "option_not_supported",
      param: "frame_seconds",
      says: '"frame_seconds" is for several pictures in "files". Leave it out.',
    },
    SHORT_SIDE_ALONE,
    {
      broken: ({ max_bytes, video_bitrate_kbps }) => max_bytes && video_bitrate_kbps,
      param: "max_bytes",
      says: '"max_bytes" does not go together with "video_bitrate_kbps".',
    },
    SIZE_BEFORE_QUALITY,
    {
      broken: ({ audio_codec, audio_bitrate_kbps }) => audio_codec === "alac" && audio_bitrate_kbps,
      param: "audio_bitrate_kbps",
      says: '"alac" loses nothing, so it has no bitrate to set. Leave "audio_bitrate_kbps" out.',
    },
    END_AFTER_START,
    {
      broken: ({ keep_subtitles, speed }) => keep_subtitles && speed,
      param: "keep_subtitles",
      says: '"keep_subtitles" does not go together with "speed": the subtitles would no longer fit the picture.',
    },
    {
      broken: ({ video_codec, ...others }) => video_codec === "copy" && DRAWS_ANEW.some((option) => option in others),
      param: "video_codec",
      says: (options) =>
        `"copy" leaves the picture as it is, so "${DRAWS_ANEW.find((option) => option in options)}" cannot change it. Choose another "video_codec", or leave one of the two out.`,
    },
  ],
  "compress-pdf": [
    ...["level", "max_bytes"].map((option) => ({
      broken: ({ profile, [option]: value }) => profile && value,
      param: option,
      says: ({ profile }) =>
        `"${option}" goes with "profile": "general" only: "${profile}" chooses for itself. Leave it out.`,
    })),
    {
      broken: ({ profile, password, keep_password }) => profile === "archive" && password && keep_password !== false,
      code: "missing_option",
      param: "keep_password",
      says: 'A PDF for an archive cannot have a lock. Send "keep_password": false for one that opens without a password.',
    },
  ],
  "split-pdf": [
    {
      broken: ({ ranges, every }) => ranges && every,
      param: "ranges",
      says: '"ranges" does not go together with "every".',
    },
  ],
  "protect-pdf": [
    {
      broken: ({ allow, edit_password }) => allow && !edit_password,
      code: "missing_option",
      param: "edit_password",
      says: '"allow" needs "edit_password". Without one, anybody could lift the limits.',
    },
    {
      broken: ({ password, open_password }) => password && !open_password,
      code: "missing_option",
      param: "open_password",
      says: '"password" only opens a file that is locked already, so anybody could open the result. Send "open_password" too: a new password, or the same one again.',
    },
    {
      broken: ({ open_password, edit_password }) => edit_password && edit_password === open_password,
      param: "edit_password",
      says: '"edit_password" is the same as "open_password", so whoever opens the file could do everything. Choose another.',
    },
  ],
  "upscale-image": [
    {
      broken: ({ restore_faces, kind }) => restore_faces && kind === "art",
      param: "restore_faces",
      says: '"restore_faces" is for photos. Leave it out, or send "kind": "photo".',
    },
  ],
  "compress-video": [SIZE_BEFORE_QUALITY],
  "edit-video": [SHORT_SIDE_ALONE, END_AFTER_START],
  "clean-audio": [
    {
      broken: ({ silence_seconds, silence_level_db, remove_silence }) =>
        (silence_seconds || silence_level_db) && !remove_silence,
      code: "missing_option",
      param: "remove_silence",
      says: '"silence_seconds" and "silence_level_db" say how "remove_silence" works. Send that too.',
    },
  ],
  "add-watermark": [
    {
      broken: ({ text }) => text?.trim() === "",
      code: "missing_option",
      param: "text",
      says: 'add-watermark needs "text".',
    },
    {
      broken: (options) => undrawable(options) !== undefined,
      param: "text",
      says: (options) =>
        `We cannot write "${undrawable(options)}" in a watermark. Latin, Greek and Cyrillic letters, digits, spaces and common signs work.`,
    },
  ],
  "make-speech": [
    {
      broken: ({ file, text }) => file && text !== undefined,
      param: "text",
      says: '"text" does not go together with "file". Send one of the two.',
    },
    {
      broken: ({ text }) => text?.trim() === "",
      code: "missing_option",
      param: "text",
      says: '"text" has no words in it. Send some, or a "file".',
    },
    {
      broken: ({ file, password }) => password && !file,
      code: "option_not_supported",
      param: "password",
      says: '"password" opens a locked PDF in "file". Leave it out.',
    },
    {
      broken: ({ text }, isTest) => isTest && text !== undefined && !cat.sampleTexts.includes(text),
      param: "text",
      says: () =>
        `With a test key "text" can only be: "${cat.sampleTexts[0]}" Or send one of our sample files in "file".`,
    },
  ],
  "edit-metadata": [
    {
      broken: ({ latitude, longitude }) => (latitude === undefined) !== (longitude === undefined),
      code: "missing_option",
      param: ({ latitude }) => (latitude === undefined ? "latitude" : "longitude"),
      says: '"latitude" and "longitude" go together.',
    },
    {
      broken: (options) => cleared(options).some((detail) => isSet(options, detail)),
      param: "clear",
      says: (options) =>
        `"clear" takes ${cleared(options).find((detail) => isSet(options, detail))} out, and the job sets it too. Leave one of the two out.`,
    },
    ...DETAILS.slice(0, 4).map((detail) => ({
      broken: ({ [detail]: value }) => value !== undefined && value.trim() === "",
      param: detail,
      says: `"${detail}" is empty. To take it out of the file, name it in "clear".`,
    })),
    ...ONE_LINE.map((detail) => ({
      broken: ({ [detail]: value }) => /[\r\n]/.test(value?.trim() ?? ""),
      param: detail,
      says: `"${detail}" is a single line. Take the line break out.`,
    })),
    {
      broken: ({ taken_at }) => taken_at !== undefined && !isRealTime(taken_at),
      param: "taken_at",
      says: '"taken_at" must be a real date and time from 1904 to 2199, with a time zone such as +01:00.',
    },
  ],
  "capture-webpage": [
    {
      broken: ({ to, ...others }) => to && OF_PAPER.some((option) => option in others),
      code: "option_not_supported",
      param: (options) => OF_PAPER.find((option) => option in options),
      says: "Paper, header and footer are for a PDF. Leave them out for a picture.",
    },
    {
      broken: ({ page_size, landscape }) => page_size === "one_page" && landscape,
      param: "landscape",
      says: 'One long sheet has no long side to turn. Leave "landscape" out.',
    },
    {
      broken: ({ url }, isTest) => isTest && new URL(url).origin !== "https://example.com",
      param: "url",
      says: "Test keys capture pages of https://example.com only.",
    },
  ],
};

const textOf = (words, options) => (typeof words === "function" ? words(options) : words);

/** Refuses options that do not go together, before anything else is done. */
export const checkOptions = (tool, options, isTest) => {
  const rule = RULES[tool]?.find(({ broken }) => broken(options, isTest));
  if (rule) throw new Fail(rule.code ?? "invalid_option", textOf(rule.says, options), textOf(rule.param, options));
};

/** Options that only say how another one works. Without that one they would do nothing, and nobody would notice. */
const GOES_WITH = {
  language: {
    other: "ocr",
    says: '"language" says in which language "ocr" reads. Send "ocr": true with it, or leave it out.',
  },
  transparency_threshold: {
    other: "transparent_color",
    says: '"transparency_threshold" says how close to "transparent_color" still counts. Send that with it, or leave it out.',
  },
};
/** The sides of a film, and of a moving picture that is made from one. */
const SIDES = { film: [2, 7680], picture: [2, 1280] };
/** Their quality also shapes each block of the picture, whatever its bitrate. */
const WEIGHS_BLOCKS = ["avi", "wmv"];
/** Nothing is left for "quality" to decide: the sound loses nothing or has an exact bitrate, and so has the picture. */
const leavesNoQuality = ({ audio_codec, audio_bitrate_kbps, video_codec, video_bitrate_kbps }, to, options) =>
  (audio_codec === "alac" || audio_bitrate_kbps) &&
  (!options.includes("video_bitrate_kbps") ||
    video_codec === "copy" ||
    (video_bitrate_kbps && !WEIGHS_BLOCKS.includes(to)));

/** What is wrong with a value of `convert` for this pair of formats, though the option is one of its own, or null. */
export const wrongValue = (set, from, to) => {
  const options = cat.pairs[from]?.[to] ?? [];
  const wrong = (param, says) => ({ param, says });
  if (set.color === "gray" && ["svg", "ai", "dwg", "dxf"].includes(to))
    return wrong("color", `A drawing in ${to} knows no "gray". Use "color" or "black_white".`);
  const idle = Object.keys(GOES_WITH).find(
    (option) => set[option] !== undefined && !set[GOES_WITH[option].other] && options.includes(GOES_WITH[option].other),
  );
  if (idle) return wrong(idle, GOES_WITH[idle].says);

  const codecs = cat.codecs[`${from} to ${to}`] ?? cat.codecs[to];
  if (!codecs || !options.includes("start_seconds")) return null; // no film and no sound
  for (const option of ["video_codec", "audio_codec"])
    if (set[option] && !codecs[option].includes(set[option]))
      return wrong(option, `"${set[option]}" does not go into ${to}. Use one of: ${codecs[option].join(", ")}.`);
  const [least, most] = cat.audioBitrates[set.audio_codec ?? codecs.audio_codec[0]] ?? [];
  if (set.audio_bitrate_kbps < least || set.audio_bitrate_kbps > most)
    return wrong("audio_bitrate_kbps", `"audio_bitrate_kbps" can be ${least} to ${most} for ${to}.`);
  const isFilm = codecs.video_codec.length > 0;
  const [narrowest, widest] = SIDES[isFilm ? "film" : "picture"];
  const side = ["width", "height"].find((option) => set[option] < narrowest || set[option] > widest);
  if (side)
    return wrong(
      side,
      `"${side}" can be ${narrowest} to ${widest} pixels in ${isFilm ? "a video" : `a ${to} made from a video`}.`,
    );
  if (!set.quality || !leavesNoQuality(set, to, options)) return null;
  const why = set.audio_codec === "alac" ? '"alac" loses nothing' : "The bitrate you ask for is exact";
  return wrong("quality", `${why}, so "quality" changes nothing. Leave it out.`);
};
