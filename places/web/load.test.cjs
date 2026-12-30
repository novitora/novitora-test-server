// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// The made-up browser of Jest has no fetch. The library has to load there all the same, and to say what it misses.
test("it loads, and says what is missing", () => {
  const { Novitora } = require("@novitora/sdk");
  expect(() => new Novitora({ apiKey: "nvt_tmp_eu_demo" })).toThrow(/no fetch here: pass one as `fetch`/);
  expect(new Novitora({ apiKey: "nvt_tmp_eu_demo", fetch: async () => null })).toBeInstanceOf(Novitora);
});
