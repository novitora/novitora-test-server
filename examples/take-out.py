# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""Takes the examples of a README out, unchanged.

Usage: take-out.py <README> <language> <folder> <name of the files, with {} for the number>
"""

import pathlib
import re
import sys

readme, language, folder, name = sys.argv[1:]
blocks = re.findall(rf"^```{language}\n(.*?)^```", pathlib.Path(readme).read_text(encoding="utf-8"), re.S | re.M)
if not blocks:
    sys.exit(f"{readme} has no example in {language}")
for number, code in enumerate(blocks):
    pathlib.Path(folder, name.format(number)).write_text(code, encoding="utf-8")
