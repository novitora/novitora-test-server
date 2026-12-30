// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// A customer's page: it imports our library by its name, as a bundler or an import map resolves it.
import * as sdk from "@novitora/sdk";
import { takeThrough } from "./steps.mjs";

globalThis.takeThrough = (given) => takeThrough(sdk, given);
