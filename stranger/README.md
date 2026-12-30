# The stranger's try

Tries a published version of our packages the way somebody does who knows only the README. It talks to the real API, so it is
no part of `npm test`, which never leaves the machine.

```sh
export NOVITORA_API_KEY=nvt_test_eu_...            # a free test key
node stranger/try.mjs node 1.7.0 --from npm        # or: cli … npm, python … pypi, action … github
docker build -t stranger stranger && docker run --rm --init --cap-drop ALL -e NOVITORA_API_KEY stranger node 1.7.0 --from npm
```

It installs the version with the line from the README, runs the README's first example unchanged, and checks a signed webhook.
Then a small proxy loses the answer to a start and breaks a download off in the middle: one job may be paid, and the saved
file has to be whole. The last line is JSON, and the exit code says the same: 0 it works, 1 it doesn't, 2 nothing can be said.
All options and every `step` stand at the head of [try.mjs](try.mjs). A second is enough for most steps, 10 to 20 for all.

**Changed something here?** `node stranger/prove.mjs` breaks copies of the published packages in 17 ways and wants each one named.
Half a minute. A new step needs a break of its own there: one that was never red proves nothing.

## The test server

[test-server.mjs](test-server.mjs) tries the packages of this repository in the same way: it installs the ones for Node.js and
Python in an empty room and runs every example of both READMEs, unchanged. It needs no key. Ten seconds.

```sh
node stranger/test-server.mjs test-server 1.0.0 --from npm                    # as people get it
node stranger/test-server.mjs test-server 0.0.1 --from folder --folder out    # as scripts/release/in-container.sh made it
node stranger/prove-test-server.mjs out 0.0.1                                 # breaks copies in 7 ways and wants each one named
```
