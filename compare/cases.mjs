// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The calls that go to both. Each case is a list of steps: a step is a request, and may use what an earlier one gave.
//
// `ask(method, path, body, headers)` sends it and gives back the answer's JSON. What is compared is in shape.mjs.
const SAMPLES = "https://novitora.com/samples";
export const sample = (name) => `${SAMPLES}/${name}`;
const key = (name) => ({ "idempotency-key": `compare-${process.pid}-${Date.now()}-${name}` });

/** One plain start for each tool. A tool that is new at the API and not in here is itself a difference. */
export const STARTS = {
  "add-subtitles": { file: sample("film.mp4"), subtitles: sample("film.srt") },
  "add-watermark": { file: sample("offer.pdf"), text: "DRAFT" },
  "capture-webpage": { url: "https://example.com/" },
  "clean-audio": { file: sample("speech.mp3") },
  "clean-pdf": { file: sample("12-pages.pdf") },
  "colorize-image": { file: sample("black-and-white.jpg") },
  "compress-image": { file: sample("photo.jpg") },
  "compress-pdf": { file: sample("12-pages.pdf") },
  "compress-video": { file: sample("film.mp4") },
  convert: { file: sample("invoice.docx"), to: "pdf" },
  "crop-image": { file: sample("photo.jpg"), crop_width: 800, crop_height: 600 },
  "crop-pdf": { file: sample("offer.pdf"), crop_top_mm: 10 },
  "delete-pdf-pages": { file: sample("12-pages.pdf"), pages: "2-3" },
  "edit-metadata": { file: sample("photo.jpg"), title: "Poppies" },
  "edit-video": { file: sample("film.mp4"), end_seconds: 2 },
  "extract-pdf-images": { file: sample("12-pages.pdf") },
  "file-info": { file: sample("12-pages.pdf") },
  "grayscale-pdf": { file: sample("offer.pdf") },
  "make-speech": { text: "Your parcel arrives on Friday between 9 and 11." },
  "make-thumbnail": { file: sample("offer.pdf") },
  "merge-pdf": { files: [sample("offer.pdf"), sample("terms.pdf")] },
  "ocr-pdf": { file: sample("scan.pdf") },
  "pdf-to-one-page": { file: sample("terms.pdf") },
  "protect-pdf": { file: sample("offer.pdf"), open_password: "secret" },
  "read-bank-statement": { file: sample("bank-statement.pdf") },
  "remove-background": { file: sample("photo.jpg") },
  "remove-image-watermark": { file: sample("watermarked.jpg") },
  "remove-metadata": { file: sample("photo.jpg") },
  "remove-pdf-watermark": { file: sample("watermarked.pdf") },
  "reorder-pdf-pages": { file: sample("terms.pdf"), order: "2,1" },
  "repair-pdf": { file: sample("offer.pdf") },
  "rotate-pdf": { file: sample("offer.pdf"), rotate: 90 },
  "split-pdf": { file: sample("terms.pdf") },
  transcribe: { file: sample("speech.mp3") },
  "unlock-pdf": { file: sample("locked.pdf"), password: "secret" },
  "upscale-image": { file: sample("black-and-white.jpg") },
};

/** What a case needs beside reading and running. */
export const NEEDS = { "a webhook": "webhooks" };

const FINAL = ["succeeded", "failed", "canceled"];
const untilItEnds = async (ask, path, thing) => {
  for (let tries = 0; !FINAL.includes(thing.status) && thing.status !== "finished" && tries < 12; tries++)
    thing = await ask("GET", `${path}/${thing.id}?wait=50`, undefined, undefined, { isPolled: true });
  return thing;
};
const run = async (ask, tool, body, headers) => {
  const job = await ask("POST", `/v1/tools/${tool}?wait=50`, body, headers, { isPolled: true });
  return job.id ? untilItEnds(ask, "/v1/jobs", job) : job;
};
/** To the end: some mistakes the API sees at once, others only when it has fetched the file. */
const convert = (body) => (ask) => run(ask, "convert", body);

export const cases = {
  account: (ask) => ask("GET", "/v1/account"),
  "no key": (ask) => ask("GET", "/v1/account", undefined, { authorization: "" }),
  "a wrong key": (ask) => ask("GET", "/v1/account", undefined, { authorization: "Bearer nvt_live_eu_wrong" }),
  "a page that is not there": (ask) => ask("GET", "/v1/nothing"),
  "a job that is not there": (ask) => ask("GET", "/v1/jobs/job_0000000000000000"),
  "a tool that is not there": (ask) => ask("POST", "/v1/tools/convrt", { file: sample("offer.pdf") }),

  "an option that is not there": convert({ file: sample("invoice.docx"), to: "pdf", qualty: 3 }),
  "a value that is not allowed": convert({ file: sample("photo.jpg"), to: "webp", quality: 1000 }),
  "no target": convert({ file: sample("invoice.docx") }),
  "no file": convert({ to: "pdf" }),
  "a target that cannot be": convert({ file: sample("invoice.docx"), to: "mp3" }),
  "an option that does nothing": convert({ file: sample("invoice.docx"), to: "pdf", width: 100 }),
  "somebody else's file with a test key": convert({ file: "https://example.org/report.docx", to: "pdf" }),
  "broken JSON": (ask) => ask("POST", "/v1/tools/convert", '{"file": '),
  "a file id that is not there": convert({ file: "file_000000000000000000", to: "pdf" }),

  "a locked PDF": (ask) => run(ask, "compress-pdf", { file: sample("locked.pdf") }),
  "a wrong password": (ask) => run(ask, "unlock-pdf", { file: sample("locked.pdf"), password: "wrong" }),
  "a broken PDF": (ask) => run(ask, "compress-pdf", { file: sample("broken.pdf") }),
  "an empty file": (ask) => run(ask, "compress-pdf", { file: sample("empty.pdf") }),
  "a link to nothing": (ask) => run(ask, "compress-pdf", { file: sample("missing.pdf") }),
  "pages past the end": (ask) => run(ask, "delete-pdf-pages", { file: sample("terms.pdf"), pages: "40-45" }),

  "the same start twice": async (ask) => {
    const same = key("same");
    const first = await ask("POST", "/v1/tools/convert", { file: sample("logo.svg"), to: "png" }, same);
    const second = await ask("POST", "/v1/tools/convert", { file: sample("logo.svg"), to: "png" }, same);
    if (first.id !== second.id) throw new Error("The same key made a second job.");
    await ask("POST", "/v1/tools/convert", { file: sample("logo.svg"), to: "jpg" }, same);
    await untilItEnds(ask, "/v1/jobs", first);
  },
  "a job, its file, and its end": async (ask) => {
    const job = await run(ask, "convert", { file: sample("logo.svg"), to: "png", reference: "compare" }, key("job"));
    const [file] = job.outputs;
    await ask("GET", `/v1/files/${file.id}`);
    await ask("HEAD", file.url);
    await ask("GET", `/v1/files/${file.id}/content`, undefined, { range: "bytes=0-9" });
    await ask("GET", `/v1/files/${file.id}/content`, undefined, { range: "bytes=999999999-" });
    await ask("POST", `/v1/jobs/${job.id}/cancel`);
    await ask("DELETE", `/v1/jobs/${job.id}`);
    await ask("GET", `/v1/jobs/${job.id}`);
    await ask("DELETE", `/v1/jobs/${job.id}`);
    await ask("HEAD", file.url);
  },
  "one job after the other": async (ask) => {
    const first = await ask("POST", "/v1/tools/convert", { file: sample("logo.svg"), to: "pdf" }, key("chain"));
    await run(ask, "make-thumbnail", { file: first.id });
  },
  "a link brought in": async (ask) => {
    const file = await ask("POST", "/v1/files/import", { url: sample("offer.pdf") });
    await ask("DELETE", `/v1/files/${file.id}`);
    await ask("GET", `/v1/files/${file.id}`);
  },
  "words of my own with a test key": (ask) => ask("POST", "/v1/tools/make-speech", { text: "Good morning." }),
  "a big file announced": async (ask) => {
    const file = await ask("POST", "/v1/files/start-upload", { name: "film.mp4", size: 12_582_912 });
    await ask("DELETE", `/v1/files/${file.id}`);
  },
  "a batch": async (ask) => {
    const batch = await ask(
      "POST",
      "/v1/batches/convert",
      { files: [sample("logo.svg"), sample("photo.jpg")], to: "webp" },
      key("batch"),
      { isPolled: true },
    );
    if (batch.id) await untilItEnds(ask, "/v1/batches", batch);
  },
  "a batch with a broken file": async (ask) => {
    const files = [sample("broken.pdf"), sample("offer.pdf")];
    const batch = await ask("POST", "/v1/batches/compress-pdf", { files }, key("broken"), { isPolled: true });
    await untilItEnds(ask, "/v1/batches", batch);
    await ask("GET", `/v1/jobs?batch_id=${batch.id}&status=failed`);
  },
  "a webhook": async (ask) => {
    const hook = await ask("POST", "/v1/webhooks", { url: "https://example.com/novitora", events: ["job.failed"] });
    await ask("PATCH", `/v1/webhooks/${hook.id}`, { enabled: false });
    await ask("GET", `/v1/webhooks/${hook.id}`);
    await ask("DELETE", `/v1/webhooks/${hook.id}`);
    await ask("POST", "/v1/webhooks", { url: "http://example.com/novitora" });
    await ask("POST", "/v1/webhooks", { url: "https://example.com/novitora", events: ["job.done"] });
  },
  "a pass for a web page": (ask) => ask("POST", "/v1/passes", { tools: ["convert"], max_jobs: 1, max_credits: 1 }),
  lists: async (ask) => {
    const reference = `compare-${process.pid}-${Date.now()}`;
    await run(ask, "convert", { file: sample("logo.svg"), to: "webp", reference });
    await ask("GET", `/v1/jobs?reference=${reference}`);
    await ask("GET", "/v1/jobs?limit=1000");
    await ask("GET", "/v1/jobs?stauts=failed");
    await ask("GET", "/v1/account?wait=10");
  },
  // All of these are refused, so they start nothing and cost nothing.
  "wrong starts": async (ask) => {
    const [file, film, sound] = ["offer.pdf", "film.mp4", "speech.mp3"].map(sample);
    const unsent = await ask("POST", "/v1/files/start-upload", { name: "offer.pdf", size: 9_999 });
    for (const [tool, body] of [
      ["convert", { file: 7, to: "jpg" }],
      ["convert", { file: [file], to: "jpg" }],
      ["convert", { file, to: "nothing" }],
      ["convert", { file, to: "jpg", quality: "much" }],
      ["convert", { file, to: "jpg", expires_in: 5 }],
      ["convert", { file, to: "jpg", deliver_to: "http://example.com/a.jpg" }],
      ["convert", { file, to: "jpg", deliver_to: "https://10.0.0.1/a.jpg" }],
      ["convert", { file, to: "jpg", deliver_headers: { "x-a": "1" } }],
      ["convert", { file: unsent.id, to: "jpg" }],
      ["convert", { files: [file, film], to: "jpg" }],
      ["convert", { file: film, to: "webm", video_codec: "h264" }],
      ["convert", { file: film, to: "mp4", audio_codec: "alac" }],
      ["convert", { file: sound, to: "m4a", audio_codec: "opus" }],
      ["convert", { file: sound, to: "mp3", audio_bitrate_kbps: 9 }],
      ["convert", { file: sound, to: "mp3", audio_bitrate_kbps: 192, quality: 50 }],
      ["merge-pdf", { files: file }],
      ["merge-pdf", { files: [file, 7] }],
      ["merge-pdf", { files: [file, "hello"] }],
      ["merge-pdf", { files: [file, unsent.id] }],
      ["merge-pdf", { files: [file, "file_000000000000000000"] }],
      ["merge-pdf", { files: [file, "job_000000000000000000"] }],
      ["add-subtitles", { file: film, subtitles: unsent.id }],
      ["protect-pdf", { file }],
    ])
      await ask("POST", `/v1/tools/${tool}`, body);
    await ask("DELETE", `/v1/files/${unsent.id}`);
  },
  // Only the file tells what is wrong with these, so the job starts and then fails.
  "a file of another kind than its name": convert({ file: sample("offer.pdf"), to: "jpg", from_format: "docx" }),
  "a moving picture that is too wide": convert({ file: sample("film.mp4"), to: "gif", width: 4000 }),
  "subtitles that are none": (ask) =>
    run(ask, "add-subtitles", { file: sample("film.mp4"), subtitles: sample("offer.pdf") }),
  "wrong batches": async (ask) => {
    const file = sample("offer.pdf");
    const unsent = await ask("POST", "/v1/files/start-upload", { name: "offer.pdf", size: 9_999 });
    const fine = { file, to: "jpg" };
    for (const [tool, body] of [
      ["convert", { to: "jpg" }],
      ["convert", { files: "hello", to: "jpg" }],
      ["convert", { files: [], to: "jpg" }],
      ["convert", { files: [file, ""], to: "jpg" }],
      ["convert", { files: [file, 7], to: "jpg" }],
      ["convert", { files: [` ${file} `, unsent.id], to: "jpg" }],
      ["convert", { files: [file, "https://example.org/a.pdf"], to: "jpg" }],
      ["convert", { files: [file], to: "jpg", qualty: 3 }],
      ["convert", { files: [file], to: "jpg", file_name: "album" }],
      ["convert", { files: [file], to: "jpg", video_codec: "h264" }],
      ["convert", { files: [file], to: "jpg", deliver_to: "https://example.com/a.jpg" }],
      ["convert", { files: [file], jobs: [fine], to: "jpg" }],
      ["convert", { jobs: fine }],
      ["convert", { jobs: "hello" }],
      ["convert", { jobs: [fine], to: "png" }],
      ["convert", { jobs: [fine, null] }],
      ["convert", { jobs: [fine, 7] }],
      ["convert", { jobs: [fine, { file }] }],
      ["convert", { jobs: [fine, { ...fine, qualty: 3 }] }],
      ["convert", { jobs: [fine, { ...fine, quality: 900 }] }],
      ["convert", { jobs: [fine, { ...fine, file: unsent.id }] }],
      ["convert", { jobs: [fine, { ...fine, webhook_url: "http://example.com/x" }] }],
      ["convert", { jobs: [fine, { ...fine, deliver_headers: { "x-a": "1" } }] }],
      ["convert", { jobs: [fine, { files: [file, file], to: "jpg" }] }],
      ["merge-pdf", { files: [file, file] }],
      ["merge-pdf", { jobs: [{ files: [file] }] }],
      ["merge-pdf", { jobs: [{ files: [file, unsent.id] }] }],
      ["make-speech", { text: "Good morning." }],
      ["protect-pdf", { files: [file] }],
    ])
      await ask("POST", `/v1/batches/${tool}`, body);
    await ask("DELETE", `/v1/files/${unsent.id}`);
  },
  "wrong links and uploads": async (ask) => {
    const url = sample("offer.pdf");
    for (const body of [
      {},
      { url: "hello" },
      { url: "http://10.0.0.1/a.pdf" },
      { url: sample("not-one-of-ours.pdf") },
      { url, nothing: 1 },
      { url, headers: { a: 1 } },
      { url, headers: { host: "x" } },
      { url, headers: "x" },
    ])
      await ask("POST", "/v1/files/import", body);
    for (const body of [{}, { name: "a.pdf" }, { name: "a.pdf", size: 0 }, { name: "a.pdf", size: 9e12 }])
      await ask("POST", "/v1/files/start-upload", body);
  },
  "what the API says about itself": async (ask) => {
    await ask("GET", "/v1/tools");
    await ask("GET", "/v1/formats");
    await ask("GET", "/v1/tools/convert?from_format=docx&to=pdf");
    await ask("GET", "/v1/tools/convert?from_format=jpg&to=gif"); // one of those that take several files
    await ask("GET", "/v1/tools/convert?from_format=mp4");
    await ask("GET", "/v1/tools/convert?from_format=docx&to=mp3");
    await ask("GET", "/v1/tools/nothing");
    await ask("GET", "/v1/webhook-public-keys");
  },
  ...Object.fromEntries(Object.entries(STARTS).map(([tool, body]) => [`tool ${tool}`, (ask) => run(ask, tool, body)])),
};
