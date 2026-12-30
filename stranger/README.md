# Try as a stranger

`try.mjs` does what somebody does who has never heard of this code and opens a package's README for the first time. It
installs one exact version into an empty folder, copies the install command and the first example from the README itself,
runs it against the real API with a free test key, and checks that the output file is really a PDF with the text from
[invoice.docx](invoice.docx).

```sh
NOVITORA_API_KEY=<a test key> node stranger/try.mjs node 1.7.0 --from npm
NOVITORA_API_KEY=<a test key> node stranger/try.mjs python 1.7.0 --from folder --folder out/
```

Then a small proxy loses the answer to a start and breaks a download off in the middle; the package has to recover, and the
file has to be whole. The last line is JSON, and the exit code says the same: 0 it works, 1 it doesn't, 2 nothing can be said.
All options and every `step` stand at the head of [try.mjs](try.mjs). A second is enough for most steps, 10 to 20 for all.

**Changed something here?** `node stranger/prove.mjs` breaks copies of the published packages in 18 ways and wants each one named.
It also wants an untouched copy of every package to pass, and no fault found where only the registry is away. Half a minute. A
new step needs a break of its own there: one that was never red proves nothing.

**A new kind of package** is one file, `kinds/<kind>.mjs`, that says what [try.mjs](try.mjs) can't know: the package's name, its
registry, how it is installed and what its installer says when the registry is in the way. `prove.mjs` stops until the kind has an
untouched copy and one without a registry there. When it needs other programs than Node.js and Python, it brings an image of its
own, `Dockerfile.<kind>`.

## The test server

[test-server.mjs](test-server.mjs) tries the packages of this repository in the same way: it installs the ones for Node.js and
Python in an empty room and runs every example of both READMEs, unchanged. It needs no key. Ten seconds.

```sh
node stranger/test-server.mjs test-server 1.0.0 --from npm                    # as people get it
node stranger/test-server.mjs test-server 0.0.1 --from folder --folder out    # as scripts/release/in-container.sh made it
node stranger/prove-test-server.mjs out 0.0.1                                 # breaks copies in 7 ways and wants each one named
```
