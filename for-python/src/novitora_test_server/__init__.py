# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
"""The Novitora API on your own machine, for your tests.

With pytest the fixture ``novitora_server`` is there by itself. Everywhere else:

>>> with start_test_server() as server:
...     client = Novitora(api_key=server.key, base_url=server.url)
"""

from ._server import NoRuntimeError, TestServer, start_test_server
from ._version import __version__

__all__ = ["NoRuntimeError", "TestServer", "__version__", "start_test_server"]
