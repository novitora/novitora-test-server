#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""Two steps of build.sh, which runs where there is Python and no Node.js.

Usage: python3 scripts/release/pack.py gather <version>         puts the server into for-node/, as for-node/build.mjs does,
                                                                and the number into the files that state it
       python3 scripts/release/pack.py npm <version> <folder>   writes the package for npm, as `npm pack` would

The number is 1.2.3, or 1.2.3-rc.1 for a trial, which Python writes 1.2.3rc1. SOURCE_DATE_EPOCH is the time the files carry.
"""

import gzip
import io
import json
import os
import re
import shutil
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
NODE, PYTHON = ROOT / "for-node", ROOT / "for-python"
NOT_NEEDED = ("update.mjs", "README.md")


def gather(version):
    if not re.fullmatch(r"\d+\.\d+\.\d+(-rc\.\d+)?", version):
        raise SystemExit(f"pack: {version} is no version")
    if (NODE / "server").exists():
        raise SystemExit("pack: for-node/server is there already, and this may be another one")
    shutil.copytree(ROOT / "server", NODE / "server", ignore=shutil.ignore_patterns(*NOT_NEEDED))
    shutil.copyfile(NODE / "index.d.mts", NODE / "index.d.cts")
    for folder in (NODE, PYTHON):
        shutil.copyfile(ROOT / "LICENSE", folder / "LICENSE")
    package = NODE / "package.json"
    package.write_text(json.dumps({**json.loads(package.read_text()), "version": version}, indent=2) + "\n")
    file = PYTHON / "src/novitora_test_server/_version.py"
    text, found = re.subn(r'__version__ = "[^"]*"', f'__version__ = "{version.replace("-rc.", "rc")}"', file.read_text())
    if found != 1:
        raise SystemExit(f"pack: {file} does not state its version once")
    file.write_text(text)


def npm(version, folder):
    about = json.loads((NODE / "package.json").read_text())
    programs = {Path(one) for one in about["bin"].values()}
    files = [NODE / "package.json", NODE / "README.md", NODE / "LICENSE"]
    for name in about["files"]:
        path = NODE / name
        files += [one for one in path.rglob("*") if one.is_file()] if path.is_dir() else [path]
    plain = io.BytesIO()
    with tarfile.open(fileobj=plain, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for path in sorted(files):
            inside = path.relative_to(NODE)
            one = tarfile.TarInfo(f"package/{inside.as_posix()}")
            data = path.read_bytes()
            one.size, one.mtime = len(data), int(os.environ["SOURCE_DATE_EPOCH"])
            one.mode = 0o755 if inside in programs else 0o644
            archive.addfile(one, io.BytesIO(data))
    name = f"{about['name'].lstrip('@').replace('/', '-')}-{version}.tgz"
    (Path(folder) / name).write_bytes(gzip.compress(plain.getvalue(), 9, mtime=0))


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["gather", number]:
            gather(number)
        case ["npm", number, target]:
            npm(number, target)
        case _:
            raise SystemExit(__doc__)
