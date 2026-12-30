// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// A customer's Supabase function: it imports our library from npm.
import * as sdk from "npm:@novitora/sdk";
import { takeThrough } from "./steps.mjs";

Deno.serve(async (request: Request) => Response.json(await takeThrough(sdk, await request.json())));
