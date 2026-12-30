# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""Usage: python run.py <blocks.json>, a list of the Python examples of one README, in their order: {kind, code}.

Runs them one after the other in one program, as somebody does who follows the page. An example that makes a client for an
address which doesn't exist (gateway.example.com) keeps its client to itself. One for a server is called as our API does. One
of the kind "py" is a part of a program that the reader has: it finds a webhook's body and headers there, and Redis."""

import base64
import hashlib
import hmac
import http.server
import io
import json
import os
import pathlib
import re
import sys
import threading
import time
import traceback
import types
import urllib.request

KEY = b"a secret of thirty-two bytes...."
os.environ["NOVITORA_WEBHOOK_SECRET"] = "whsec_" + base64.b64encode(KEY).decode()
os.environ.setdefault("AZURE_STORAGE_CONNECTION_STRING", "UseDevelopmentStorage=true")


class _Reader:
    """Non-seekable stream with only read(size), as an HTTP or S3 body gives."""

    def __init__(self, data: bytes) -> None:
        self._buf = io.BytesIO(data)

    def read(self, size: int = -1) -> bytes:
        return self._buf.read(size)

    def __enter__(self) -> "_Reader":
        return self

    def __exit__(self, *_: object) -> None:
        self._buf.close()


class _Writer:
    def __init__(self, save) -> None:
        self._save = save
        self._chunks: list[bytes] = []

    def write(self, data: bytes) -> int:
        assert isinstance(data, (bytes, bytearray)), f"expected bytes, got {type(data).__name__}"
        self._chunks.append(bytes(data))
        return len(data)

    def __enter__(self) -> "_Writer":
        return self

    def __exit__(self, exc_type: object, *_: object) -> None:
        if exc_type is None:
            self._save(b"".join(self._chunks))


def _read_all(source: object) -> bytes:
    if hasattr(source, "read"):
        parts: list[bytes] = []
        while chunk := source.read(8192):
            parts.append(bytes(chunk))
        return b"".join(parts)
    return b"".join(bytes(chunk) for chunk in source)


stored: dict[tuple[str, str], bytes] = {}


def _install_stores() -> None:
    """Small stand-ins for cloud storage libraries so README streaming examples run without the internet."""

    def _put(bucket: str, key: str, data: bytes) -> None:
        assert isinstance(bucket, str) and bucket and isinstance(key, str) and key
        stored[(bucket, key)] = data

    # boto3 (Amazon S3 / Cloudflare R2)
    class _S3:
        def get_object(self, *, Bucket: str, Key: str) -> dict:
            data = pathlib.Path(Key).read_bytes()
            return {"Body": _Reader(data), "ContentLength": len(data)}

        def upload_fileobj(self, fileobj: object, bucket: str, key: str) -> None:
            _put(bucket, key, _read_all(fileobj))

    boto3 = types.ModuleType("boto3")
    boto3.client = lambda service, **_: _S3() if service == "s3" else (_ for _ in ()).throw(ValueError(service))
    sys.modules["boto3"] = boto3

    # google.cloud.storage
    class _GCSBlob:
        def __init__(self, bucket: str, key: str, data: bytes | None = None) -> None:
            self._bucket = bucket
            self._key = key
            self._data = data
            self.size = None if data is None else len(data)

        def open(self, mode: str = "r") -> object:
            if mode == "rb":
                assert self._data is not None
                return _Reader(self._data)
            if mode == "wb":
                return _Writer(lambda got: _put(self._bucket, self._key, got))
            raise ValueError(f"unsupported mode {mode!r}")

    class _GCSBucket:
        def __init__(self, name: str) -> None:
            self._name = name

        def get_blob(self, key: str) -> _GCSBlob:
            return _GCSBlob(self._name, key, pathlib.Path(key).read_bytes())

        def blob(self, key: str) -> _GCSBlob:
            return _GCSBlob(self._name, key)

    class _GCSClient:
        def bucket(self, name: str) -> _GCSBucket:
            return _GCSBucket(name)

    google = types.ModuleType("google")
    google_cloud = types.ModuleType("google.cloud")
    gcs = types.ModuleType("google.cloud.storage")
    gcs.Client = _GCSClient
    google.cloud = google_cloud
    google_cloud.storage = gcs
    sys.modules["google"] = google
    sys.modules["google.cloud"] = google_cloud
    sys.modules["google.cloud.storage"] = gcs

    # azure.storage.blob
    class _AzureDownload:
        def __init__(self, data: bytes) -> None:
            self._data = data
            self.size = len(data)

        def chunks(self):
            half = max(1, len(self._data) // 2)
            for i in range(0, len(self._data), half):
                yield self._data[i : i + half]

    class _AzureContainer:
        def __init__(self, name: str) -> None:
            self._name = name

        def download_blob(self, key: str) -> _AzureDownload:
            return _AzureDownload(pathlib.Path(key).read_bytes())

        def upload_blob(self, name: str, data: object, *, length: int | None = None) -> None:
            got = _read_all(data)
            if length is not None:
                assert isinstance(length, int) and len(got) == length, f"length {length} != {len(got)}"
            _put(self._name, name, got)

    class _BlobServiceClient:
        @classmethod
        def from_connection_string(cls, conn_str: str) -> "_BlobServiceClient":
            assert isinstance(conn_str, str) and conn_str
            return cls()

        def get_container_client(self, name: str) -> _AzureContainer:
            return _AzureContainer(name)

    azure = types.ModuleType("azure")
    azure_storage = types.ModuleType("azure.storage")
    azure_blob = types.ModuleType("azure.storage.blob")
    azure_blob.BlobServiceClient = _BlobServiceClient
    azure.storage = azure_storage
    azure_storage.blob = azure_blob
    sys.modules["azure"] = azure
    sys.modules["azure.storage"] = azure_storage
    sys.modules["azure.storage.blob"] = azure_blob


def _start_sample_server() -> http.server.ThreadingHTTPServer:
    """Serves local sample files so urllib.request.urlopen('https://novitora.com/samples/...') works offline."""

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            name = self.path.lstrip("/")
            target = pathlib.Path(name).resolve()
            root = pathlib.Path.cwd().resolve()
            if not name or root not in target.parents or not target.is_file():
                self.send_error(404)
                return
            data = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_: object) -> None:
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    real_urlopen = urllib.request.urlopen
    prefix = "https://novitora.com/samples/"

    def _urlopen(url, *args, **kwargs):
        if isinstance(url, str) and url.startswith(prefix):
            url = f"http://127.0.0.1:{port}/{url.removeprefix(prefix)}"
        return real_urlopen(url, *args, **kwargs)

    urllib.request.urlopen = _urlopen
    return server


_install_stores()
_sample_server = _start_sample_server()


BODY = b'{"id":"evt_1","type":"job.succeeded","data":{"id":"job_1","download_url":"https://example.com/x"}}'


def signed() -> dict:
    now = str(int(time.time()))
    signature = base64.b64encode(hmac.new(KEY, b"evt_1." + now.encode() + b"." + BODY, hashlib.sha256).digest()).decode()
    return {"webhook-id": "evt_1", "webhook-timestamp": now, "webhook-signature": "v1," + signature}


def in_flask(mine: dict, body: bytes) -> int:
    app = mine["app"]
    rule = next(one.rule for one in app.url_map.iter_rules() if "POST" in one.methods)
    return app.test_client().post(rule, data=body, headers=signed()).status_code


def in_fastapi(mine: dict, body: bytes) -> int:
    from fastapi.testclient import TestClient

    path = re.search(r'@app\.post\("(.*?)"', mine["__code"]).group(1)
    return TestClient(mine["app"]).post(path, content=body, headers=signed()).status_code


def in_django(mine: dict, body: bytes) -> int:
    import django
    from django.conf import settings
    from django.test import RequestFactory

    if not settings.configured:
        settings.configure(ALLOWED_HOSTS=["*"])
        django.setup()
    view = mine[re.findall(r"^def (\w+)", mine["__code"], re.M)[-1]]
    assert getattr(view, "csrf_exempt", False), "Django refuses a call from outside without @csrf_exempt"
    request = RequestFactory().post("/", data=body, content_type="application/json", headers=signed())
    return view(request).status_code


SERVERS = {"flask": in_flask, "fastapi": in_fastapi, "django": in_django}


class Redis:
    def __init__(self) -> None:
        self.kept: dict = {}

    def set(self, key: str, value: str, nx: bool = False, ex: int = 0) -> object:
        if nx and key in self.kept:
            return None
        self.kept[key] = value
        return True

    def get(self, key: str) -> object:
        return self.kept.get(key)

    def delete(self, key: str) -> None:
        self.kept.pop(key, None)


known: dict = {}
wrong = []
try:
    with open(sys.argv[1], encoding="utf8") as file:
        blocks = json.load(file)
    for number, block in enumerate(blocks, 1):
        code = block["code"]
        mine = {**known, "__name__": f"example_{number}", "__code": code}
        redis = Redis()
        stored.clear()
        if block["kind"] == "py":
            mine.update(redis=redis, body=BODY, headers=signed(), handlers={"job.succeeded": print})
        try:
            exec(compile(code, f"example {number}", "exec"), mine)
            for name, call in SERVERS.items():
                if re.search(rf"^(from|import) {name}\b", code, re.M):
                    got = [call(mine, one) for one in (BODY, BODY + b" ")]
                    assert got == [200, 400], f"the example answers {got}, and should answer [200, 400]"
            if "redis." in code:
                assert list(redis.kept.values()) == ["done"], f"the example leaves {redis.kept} behind"
            if re.search(r"^(?:from|import) (?:boto3|google\.cloud|azure\.storage)\b", code, re.M):
                assert stored and all(stored.values()), f"the example saved nothing in the store: {stored}"
        except BaseException:
            wrong.append(number)
            print(f"example {number} of README.md:\n{code}\n{traceback.format_exc()}", file=sys.stderr)
        if block["kind"] == "python" and "example.com/" not in code and "example.com:" not in code:
            known.update(mine)
finally:
    _sample_server.shutdown()
    _sample_server.server_close()
print(json.dumps({"ran": len(blocks), "wrong": wrong}))
sys.exit(bool(wrong))
