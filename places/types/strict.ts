// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Read by the type check only, as an ES module and as CommonJS, with every strict setting that TypeScript has.
// Each line after "@ts-expect-error" has to be wrong: that is what an editor shows for a slip.
import { APIError, type Batch, type FileInput, hasEnded, Novitora, verifyWebhook } from "@novitora/sdk";

export const check = async (novitora: Novitora, file: FileInput, width: number, maxWait?: number): Promise<void> => {
  const job = await novitora.run("convert", { file, to: "pdf", width }, { idempotencyKey: "order-1", maxWait: 60_000 });
  const ended: boolean = hasEnded(job);
  await novitora.run("a-tool-of-2028", { anything: 1 });
  // @ts-expect-error a misspelt field
  await novitora.run("compress-pdf", { file, levl: "strong" });
  // @ts-expect-error a misspelt setting of the call
  await novitora.run("convert", { file, to: "pdf" }, { idempotencykey: "order-1" });
  // @ts-expect-error a misspelt setting of the client
  new Novitora({ apikey: "nvt_live_eu_x" });
  // @ts-expect-error a field of another tool
  await novitora.run("merge-pdf", { file });
  // Settings that may be missing are often passed on as they came.
  await novitora.run("convert", { file, to: "pdf" }, { maxWait });
  const { data } = await novitora.run("file-info", { file });
  const pages: number | null | undefined = data?.page_count;
  const batch: Batch = await novitora.batches.run("convert", { files: [file], to: "pdf" });
  const bytes: Uint8Array = await (await novitora.download(batch)).bytes();
  for await (const one of novitora.jobs.list({ status: "failed" })) console.log(one.id, one.error?.message);
  try {
    const event = await verifyWebhook("", new Headers(), { secret: "whsec_" });
    console.log(event.id, event.type, ended, pages, bytes.length);
  } catch (error) {
    if (error instanceof APIError) console.log(error.status, error.code, error.requestId, error.retryAfter);
  }
};
