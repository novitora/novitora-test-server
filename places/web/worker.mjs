// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// A customer's Worker: it imports our library by its name, as wrangler bundles it.
import * as sdk from "@novitora/sdk";
import { takeThrough } from "./steps.mjs";

export default { fetch: async (request) => Response.json(await takeThrough(sdk, await request.json())) };
