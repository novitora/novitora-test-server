// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The same for the part that needs a disk.
import { fromPath, Novitora, save, verifyWebhook } from "@novitora/sdk/node";

export const check = async (novitora: Novitora): Promise<string> => {
  const job = await novitora.run("convert", { file: fromPath("invoice.docx"), to: "pdf" });
  // @ts-expect-error a number is no path
  fromPath(1);
  // As the README has it: what the environment holds may be missing, and the library says so itself.
  const event = await verifyWebhook("", {}, { secret: process.env["NOVITORA_WEBHOOK_SECRET"] });
  console.log(event.id, new Novitora({ apiKey: process.env["MY_KEY"] }));
  return save(novitora.download(job), "out/");
};
