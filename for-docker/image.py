#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""The test server as a container, made without Docker: one layer of ours on top of the base that base.json names.

Usage: python3 for-docker/image.py base                         asks for the newest base and writes base.json
       python3 for-docker/image.py base --check                 fails when there is a newer one
       python3 for-docker/image.py make <version> <folder>      writes our part of the image into the folder
       python3 for-docker/image.py load <version> <folder> <name>   the whole image into this machine's Docker
       python3 for-docker/image.py push <version> <folder> <repository> [<tag> ...]
                                                                 gives it to a registry, such as ghcr.io/novitora/x

`make` needs no network and gives the same bytes each time, so a second build elsewhere can be held against the first:
  novitora-test-server-<version>.image.json   the list of what is in the image for each kind of processor. Its SHA-256 is
                                              the digest of the image, so whoever signs this file has signed all of it
  novitora-test-server-<version>.image.tar    our layer, the settings and the manifests that the list names
The layers of the base are fetched by `load` and `push`, each by its checksum. SOURCE_DATE_EPOCH is the time the files carry.
`push` signs in with REGISTRY_USER and REGISTRY_TOKEN when they are set. It needs Python 3.11 or later and no package.
"""

import base64
import gzip
import hashlib
import io
import json
import os
import platform
import re
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = Path(__file__).with_name("base.json")
BASE_IMAGE = "gcr.io/distroless/nodejs24-debian13"  # Node.js, the certificates and nothing to log in to
BASE_TAG = "nonroot"
PROCESSORS = ("amd64", "arm64")
INDEX = "application/vnd.oci.image.index.v1+json"
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
CONFIG = "application/vnd.oci.image.config.v1+json"
LAYER = "application/vnd.oci.image.layer.v1.tar+gzip"
SECOND = 1_000_000_000  # Docker counts in nanoseconds
# Only whether somebody listens: a request would stand among the calls of the test and take a mistake that waits for the next one.
IS_UP = "require('node:net').connect(8787, '127.0.0.1', () => process.exit(0)).on('error', () => process.exit(1))"
SETTINGS = {
    "Entrypoint": ["/nodejs/bin/node", "/app/cli.mjs"],
    "Cmd": ["--container"],
    "WorkingDir": "/app",
    "ExposedPorts": {"8787/tcp": {}},
    "Healthcheck": {
        "Test": ["CMD", "/nodejs/bin/node", "-e", IS_UP],
        "Interval": 2 * SECOND,
        "Timeout": 3 * SECOND,
        "StartPeriod": 10 * SECOND,
        "Retries": 10,
    },
}
LABELS = {
    "title": "Novitora test server",
    "description": "The Novitora API for your tests: no key, no network, no cost, and mistakes on demand.",
    "source": "https://github.com/novitora/novitora-test-server",
    "documentation": "https://novitora.com/docs/api/test-server",
    "licenses": "MIT",
    "vendor": "Uptraff Ltd",
}


def digest_of(data):
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def to_json(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True).encode()


class Registry:
    """One repository of a registry, spoken to as the OCI distribution specification says."""

    def __init__(self, image, user=None, token=None):
        self.host, _, self.name = image.partition("/")
        plain = re.match(r"(localhost|127\.0\.0\.1)(:|$)", self.host)
        self.address = f"{'http' if plain else 'https'}://{self.host}/v2/{self.name}/"
        self.login = user and token and base64.b64encode(f"{user}:{token}".encode()).decode()
        self.pass_ = None

    def sign_in(self, asks):
        """Trades our login, or nothing, for the pass that the registry asks for."""
        said = dict(re.findall(r'(\w+)="([^"]*)"', asks))
        # The login goes to nobody but the registry itself.
        if urllib.parse.urlsplit(said["realm"])[:2] != ("https", self.host):
            raise SystemExit(f"image: {self.host} sends us to {said['realm']}")
        scope = f"repository:{self.name}:pull{',push' if self.login else ''}"
        words = urllib.parse.urlencode({"service": said.get("service", ""), "scope": scope})
        request = urllib.request.Request(f"{said['realm']}?{words}")
        if self.login:
            request.add_unredirected_header("Authorization", f"Basic {self.login}")
        with urllib.request.urlopen(request, timeout=60) as response:
            answer = json.load(response)
        self.pass_ = answer.get("token") or answer["access_token"]

    def ask(self, method, path, data=None, headers=None):
        address = urllib.parse.urljoin(self.address, path)
        for last in (False, False, False, True):
            request = urllib.request.Request(address, data=data, method=method, headers=headers or {})
            if self.pass_:
                # Not sent on: a layer lies with somebody else, who has an address of its own for it.
                request.add_unredirected_header("Authorization", f"Bearer {self.pass_}")
            try:
                with urllib.request.urlopen(request, timeout=300) as response:
                    return response.headers, response.read()
            except urllib.error.HTTPError as error:
                if error.code == 401 and not self.pass_:
                    self.sign_in(error.headers["WWW-Authenticate"])
                elif last or error.code < 500:
                    raise
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                if last:
                    raise
            time.sleep(1)
        raise AssertionError

    def read(self, kind, name):
        """A blob or a manifest. What we asked for by its checksum has to have it."""
        data = self.ask("GET", f"{kind}/{name}", headers={"Accept": f"{INDEX}, {MANIFEST}"} if kind == "manifests" else {})[1]
        if name.startswith("sha256:") and digest_of(data) != name:
            raise SystemExit(f"image: {self.host} gave something else for {name}")
        return data

    def has(self, digest):
        try:
            self.ask("HEAD", f"blobs/{digest}")
            return True
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
            return False

    def give(self, digest, data):
        """Uploads a blob when it is not there yet. `data` is asked for only then."""
        if self.has(digest):
            return
        place = self.ask("POST", "blobs/uploads/", b"")[0]["Location"]
        place = urllib.parse.urljoin(self.address, place)
        if not place.startswith(self.address):
            raise SystemExit(f"image: {self.host} sends the upload to {place}")
        place += f"{'&' if '?' in place else '?'}digest={urllib.parse.quote(digest)}"
        self.ask("PUT", place, data(), {"Content-Type": "application/octet-stream"})


def newest_base():
    registry = Registry(BASE_IMAGE)
    index = registry.read("manifests", BASE_TAG)
    base = {"image": BASE_IMAGE, "digest": digest_of(index), "processors": {}}
    for one in json.loads(index)["manifests"]:
        if one["platform"]["architecture"] in PROCESSORS:
            manifest = json.loads(registry.read("manifests", one["digest"]))
            base["processors"][one["platform"]["architecture"]] = {
                "platform": one["platform"],
                "config": json.loads(registry.read("blobs", manifest["config"]["digest"])),
                "layers": manifest["layers"],
            }
    return base


def our_layer(epoch):
    """The program and the server as a layer: the same order, owner, rights and time wherever it is made."""
    files = {"app/LICENSE": ROOT / "LICENSE", "app/cli.mjs": ROOT / "for-node/cli.mjs"}
    server = ROOT / "for-node/server"
    files |= {f"app/server/{path.relative_to(server).as_posix()}": path for path in server.rglob("*") if path.is_file()}
    folders = {str(parent) for name in files for parent in Path(name).parents if str(parent) != "."}
    plain = io.BytesIO()
    with tarfile.open(fileobj=plain, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name in sorted(folders | files.keys()):
            one = tarfile.TarInfo(name)
            one.mtime = epoch
            if name in folders:
                one.type, one.mode = tarfile.DIRTYPE, 0o755
                archive.addfile(one)
            else:
                data = files[name].read_bytes()
                one.size, one.mode = len(data), 0o644
                archive.addfile(one, io.BytesIO(data))
    return plain.getvalue()


def make(version, folder):
    epoch = int(os.environ["SOURCE_DATE_EPOCH"])
    created = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))
    base = json.loads(BASE.read_text())
    labels = {f"org.opencontainers.image.{key}": value for key, value in {**LABELS, "version": version}.items()}
    plain = our_layer(epoch)
    layer = gzip.compress(plain, 9, mtime=0)
    parts = {digest_of(layer): layer}

    def add(data):
        parts[digest_of(data)] = data
        return {"digest": digest_of(data), "size": len(data)}

    manifests = []
    for one in base["processors"].values():
        config = one["config"]
        config = {
            **config,
            "created": created,
            "config": {**config["config"], **SETTINGS, "Labels": labels},
            "history": [*config["history"], {"created": created, "created_by": "for-docker/image.py", "comment": "the test server"}],
            "rootfs": {"type": "layers", "diff_ids": [*config["rootfs"]["diff_ids"], digest_of(plain)]},
        }
        manifest = {
            "schemaVersion": 2,
            "mediaType": MANIFEST,
            "config": {"mediaType": CONFIG, **add(to_json(config))},
            "layers": [*one["layers"], {"mediaType": LAYER, "digest": digest_of(layer), "size": len(layer)}],
            "annotations": labels,
        }
        manifests.append({"mediaType": MANIFEST, **add(to_json(manifest)), "platform": one["platform"]})
    index = to_json({"schemaVersion": 2, "mediaType": INDEX, "manifests": manifests, "annotations": labels})
    name = Path(folder) / f"novitora-test-server-{version}"
    Path(f"{name}.image.json").write_bytes(index)
    with tarfile.open(f"{name}.image.tar", "w", format=tarfile.USTAR_FORMAT) as archive:
        for digest, data in sorted(parts.items()):
            one = tarfile.TarInfo(digest.replace(":", "/"))
            one.size, one.mtime, one.mode = len(data), epoch, 0o644
            archive.addfile(one, io.BytesIO(data))


def read_made(version, folder):
    """The list and our parts, each held against its checksum."""
    name = Path(folder) / f"novitora-test-server-{version}"
    index = Path(f"{name}.image.json").read_bytes()
    with tarfile.open(f"{name}.image.tar") as archive:
        parts = {one.name.replace("/", ":", 1): archive.extractfile(one).read() for one in archive if one.isfile()}
    for digest, data in parts.items():
        if digest_of(data) != digest:
            raise SystemExit(f"image: {digest} in {name}.image.tar is not what its name says")
    return index, parts


def load(version, folder, name):
    """Hands Docker one archive in both of its ways: the older reads manifest.json, the newer index.json."""
    index, parts = read_made(version, folder)
    own = {"x86_64": "amd64", "AMD64": "amd64", "aarch64": "arm64", "arm64": "arm64"}[platform.machine()]
    listed = next(one for one in json.loads(index)["manifests"] if one["platform"]["architecture"] == own)
    manifest = json.loads(parts[listed["digest"]])
    registry = Registry(BASE_IMAGE)
    place = lambda digest: f"blobs/{digest.replace(':', '/')}"  # noqa: E731
    wanted = [listed["digest"], manifest["config"]["digest"], *(one["digest"] for one in manifest["layers"])]
    with ThreadPoolExecutor(8) as several:
        found = several.map(lambda one: (place(one), parts.get(one) or registry.read("blobs", one)), dict.fromkeys(wanted))
        files = dict(found)
    files["oci-layout"] = to_json({"imageLayoutVersion": "1.0.0"})
    files["index.json"] = to_json(
        {
            "schemaVersion": 2,
            "manifests": [{**listed, "annotations": {"io.containerd.image.name": f"docker.io/library/{name}"}}],
        }
    )
    layers = [place(one["digest"]) for one in manifest["layers"]]
    files["manifest.json"] = to_json([{"Config": place(manifest["config"]["digest"]), "RepoTags": [name], "Layers": layers}])
    with tempfile.TemporaryFile() as whole:
        with tarfile.open(fileobj=whole, mode="w") as archive:
            for path, data in files.items():
                one = tarfile.TarInfo(path)
                one.size = len(data)
                archive.addfile(one, io.BytesIO(data))
        whole.seek(0)
        subprocess.run(["docker", "load", "--quiet"], stdin=whole, check=True)


def push(version, folder, image, tags):
    index, parts = read_made(version, folder)
    base = Registry(BASE_IMAGE)
    target = Registry(image, os.environ.get("REGISTRY_USER"), os.environ.get("REGISTRY_TOKEN"))
    manifests = [one["digest"] for one in json.loads(index)["manifests"]]
    wanted = set()
    for digest in manifests:
        manifest = json.loads(parts[digest])
        wanted |= {one["digest"] for one in (manifest["config"], *manifest["layers"])}
    target.has(max(wanted))  # signs in once, before many ask at the same time
    with ThreadPoolExecutor(8) as several:
        list(several.map(lambda one: target.give(one, lambda: parts.get(one) or base.read("blobs", one)), wanted))
    for name, kind, data in (
        *((digest, MANIFEST, parts[digest]) for digest in manifests),
        *((tag, INDEX, index) for tag in (digest_of(index), *tags)),
    ):
        target.ask("PUT", f"manifests/{name}", data, {"Content-Type": kind})
    for name in (digest_of(index), *tags):
        if target.read("manifests", name) != index:
            raise SystemExit(f"image: {image} does not give out what we handed over as {name}")
    print(f"{image}@{digest_of(index)}")


def main(words):
    match words:
        case ["base"]:
            BASE.write_text(json.dumps(newest_base(), indent=1) + "\n")
        case ["base", "--check"]:
            if newest_base()["digest"] != json.loads(BASE.read_text())["digest"]:
                raise SystemExit("image: there is a newer base. Run: python3 for-docker/image.py base")
        case ["make", version, folder]:
            make(version, folder)
        case ["load", version, folder, name]:
            load(version, folder, name)
        case ["push", version, folder, image, *tags]:
            push(version, folder, image, tags)
        case _:
            raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
