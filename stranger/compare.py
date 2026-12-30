"""Usage: python -I compare.py <wheel> <site-packages>
Are the installed files of a Python package the ones in its wheel, byte for byte? Ends with one line when they are not."""

import pathlib
import sys
import zipfile

wheel, place = sys.argv[1], pathlib.Path(sys.argv[2])
# pip writes these itself.
BY_PIP = {"RECORD", "INSTALLER", "REQUESTED", "direct_url.json"}

with zipfile.ZipFile(wheel) as archive:
    packed = {name: archive.read(name) for name in archive.namelist() if not name.endswith("/")}
tops = {name.split("/")[0] for name in packed}
for name, data in packed.items():
    path = place / name
    if ".dist-info/" in name and path.name in BY_PIP:
        continue
    if not path.is_file():
        sys.exit(f"Error: {name} is in the package and was not installed")
    if path.read_bytes() != data:
        sys.exit(f"Error: {name} was installed with other content")
for top in tops:
    for path in (place / top).rglob("*"):
        name = path.relative_to(place).as_posix()
        if path.is_dir() or "__pycache__" in path.parts or path.name in BY_PIP or name in packed:
            continue
        sys.exit(f"Error: {name} was installed and is not in the package")
