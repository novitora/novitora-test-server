# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""Usage: python send.py <address> <file> <folder for the result>, with the installed library on the path.

Sends one file from the disk, waits, saves the result, and prints how that ended as one line of JSON."""

import json
import sys

from novitora import Novitora, from_path, save

address, file, out = sys.argv[1:]
said = {}
try:
    client = Novitora(api_key="nvt_live_eu_demo", base_url=address)
    job = client.run("convert", {"file": from_path(file), "to": "pdf"})
    said["status"] = job["status"]
    said["saved"] = str(save(client.download(job), out + "/"))
except Exception as error:
    said["error"] = f"{type(error).__name__}: {error}"
print(json.dumps(said))
