// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The fonts of a team. A made-up font is a file whose name says what it is: Brand-Bold.ttf is the bold one of the family
// Brand, broken.ttf is no font.
import { marks } from "./accounts.mjs";
import { later, newId, nextNumber, now, SPEED } from "./basics.mjs";
import { err, Fail } from "./errors.mjs";
import { takeFile } from "./files.mjs";

const KINDS = ["ttf", "otf", "woff", "woff2"];
const MOST_BYTES = 30 * 1048576;

export function addFont(c, input) {
  if (!c.a.business) throw new Fail("missing_scope", "Fonts of your own need the plan Business.");
  if (input.licensed !== true)
    throw new Fail(
      "invalid_option",
      '"licensed" has to be true: it is your word that the licence allows this.',
      "licensed",
    );
  const file = takeFile(c, input.file, "file");
  const font = {
    n: nextNumber(),
    id: newId("font"),
    ...marks(c),
    name: file.name || "font",
    family: null,
    style: null,
    format: null,
    size: null,
    status: "checking",
    error: null,
    created: now(),
    expires: null,
  };
  const check = () => {
    if (file.status === "importing") {
      font.timer = setTimeout(check, 50);
      return;
    }
    const kind = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
    const problem =
      file.error ??
      (!KINDS.includes(kind)
        ? err("unsupported_file", `A font is one of: ${KINDS.join(", ")}.`, "file")
        : /bitmap/.test(font.name)
          ? err("unsupported_file", "This font holds pictures of letters, not their outlines.", "file")
          : /broken/.test(font.name)
            ? err("file_damaged", "This is no font that can be read.", "file")
            : file.size > MOST_BYTES
              ? err("file_too_large", `A font can be ${MOST_BYTES} bytes at most.`, "file")
              : null);
    font.name = file.name;
    if (!String(input.file).startsWith("file_")) c.a.files.delete(file.id);
    if (problem) {
      Object.assign(font, { status: "refused", error: problem, expires: later(86400) });
      return;
    }
    const [family, style = "Regular"] = font.name.replace(/\.[^.]+$/, "").split("-");
    Object.assign(font, {
      status: "ready",
      family,
      style,
      format: kind === "otf" ? "otf" : "ttf",
      size: file.size,
      restricted: /restricted/.test(font.name),
    });
  };
  font.timer = setTimeout(check, 1000 / SPEED);
  c.a.fonts.set(font.id, font);
  return font;
}

export const showFont = (font) => ({
  id: font.id,
  name: font.name,
  family: font.family,
  style: font.style,
  format: font.format,
  size: font.size,
  restricted: font.restricted ?? null,
  status: font.status,
  error: font.error,
  created_at: font.created,
  expires_at: font.expires,
});
