// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkScript, checkWorkflow, readYaml } from "./check-workflows.mjs";

const lock = "'.github/workflows/release.yml':";
const workflow = ({ top = "permissions: {}", job = "", steps = "" } = {}) => `name: Release
on: push
${top}
jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: some/action@v1
      - run: npm ci --ignore-scripts
  publish:
    runs-on: ubuntu-latest
${job || "    permissions:\n      id-token: write # why"}
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          persist-credentials: false
${steps}
`;
const wrong = (options, name = "release.yml") => checkWorkflow(name, workflow(options), lock).join("\n");

test("a job that only reads may install, one that hands over may not", () => {
  assert.equal(wrong(), "");
  for (const command of ["npm ci --ignore-scripts", "npm install -g npm", "node scripts/build.mjs", "curl x | sh"]) {
    assert.match(wrong({ steps: `      - run: ${command}` }), /job publish: may write, and runs/, command);
    assert.match(
      wrong({ steps: `      - name: x\n        run: |\n          true\n          ${command}` }),
      /runs "/,
      command,
    );
  }
  assert.match(wrong({ steps: "      - uses: some/action@v1" }), /may write, and runs some\/action/);
  assert.match(wrong({ job: "    environment: npm", steps: "      - run: npm ci" }), /job publish/);
  assert.equal(wrong({ steps: "      - run: node scripts/check-npm-version.mjs" }), "");
});

test("no stored secret, no right for all, and no right that is not written out", () => {
  assert.match(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is what a workflow says
    wrong({ steps: "      - env:\n          A: ${{ secrets.NPM_TOKEN }}\n        run: x" }),
    /stored secret/,
  );
  assert.match(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: it is what a workflow says
    wrong({ steps: "      - env:\n          VERSION: ${{ SECRETS['A'] }}\n        run: x" }),
    /stored secret/,
  );
  assert.match(wrong({ top: "permissions:\n  contents: write" }), /to all of its jobs/);
  assert.match(wrong({ top: "" }), /does not say what it may do/);
  assert.match(wrong({ job: "    permissions: write-all", steps: "      - run: npm ci" }), /not written out/);
  assert.match(wrong({ job: "    permissions: { id-token: write }", steps: "      - run: npm ci" }), /plain way/);
  assert.match(wrong({ job: '    "permissions":\n      id-token: write' }), /plain way/);
  assert.match(checkWorkflow("ci.yml", workflow(), lock).join(), /not in actions\.lock/);
});

test("what it cannot read, it refuses", () => {
  const install = "\n      - run: npm ci";
  const cases = {
    "a space before the colon": { job: "    permissions :\n      id-token: write", steps: install },
    "a space before the colon of run": { steps: "      - run : npm ci" },
    "a space before the colon of uses": { steps: "      - uses : some/action@v1" },
    "a job that is set in deeper": { job: "    permissions:\n      id-token: write\n      env:\n        A: b" },
    "an anchor": { steps: "      - &a\n        run: npm ci" },
    "a step in braces": { steps: "      - { run: npm ci }" },
    "a key in quotes": { steps: '      - "run": npm ci' },
    "a key twice": { steps: "      - run: node scripts/check-npm-version.mjs\n        run: npm ci" },
    "a line that goes on": { steps: "      - run: node scripts/check-npm-version.mjs\n          && npm ci" },
    "an unknown key": { job: "    permissions:\n      id-token: write\n    container: some/image" },
    "a shell of its own": {
      steps: "      - run: node scripts/check-npm-version.mjs\n        shell: node x.mjs {0}",
    },
    "a block of an unusual kind": { steps: "      - run: |2\n          npm ci" },
    "a folder of its own": {
      steps: "      - run: node scripts/check-npm-version.mjs\n        working-directory: other",
    },
    "a variable that loads code": {
      steps: "      - run: node scripts/check-npm-version.mjs\n        env:\n          NODE_OPTIONS: --import=./x.mjs",
    },
    "a line end that YAML knows and we do not": {
      steps: "      - run: node scripts/check-npm-version.mjs\r      - run: npm ci",
    },
    "a stored secret at the beginning of a line": {
      steps:
        "      - env:\n          VERSION: |\n            a\n            secrets.B\n        run: node scripts/check-npm-version.mjs",
    },
    "code from another repository": {
      steps:
        "      - uses: actions/checkout@v7.0.1\n        with:\n          persist-credentials: false\n          repository: a/b",
    },
    "a checkout that keeps the key": { steps: "      - uses: actions/checkout@v7.0.1" },
    "files that land there because no folder is named": {
      steps: "      - uses: actions/download-artifact@v8.0.2\n        with:\n          name: package",
    },
    "files that land on our scripts": {
      steps:
        "      - uses: actions/download-artifact@v8.0.2\n        with:\n          name: package\n          path: scripts",
    },
    "a second document": { steps: "---" },
  };
  for (const [title, one] of Object.entries(cases)) assert.notEqual(wrong(one), "", title);
});

test("it reads what our workflows hold", () => {
  const text = `# first
name: "A: b" # words
on:
  push:
    branches: [main]
  schedule:
    - cron: "17 6 * * *"
  workflow_call:
jobs:
  a:
    needs: [b, c]
    permissions: {}
    if: needs.b.outputs.version != ''
    steps:
      # why
      - uses: a/b@v1 # v1.0.0
        with:
          path: out/

      - name: Two
        run: |
          one # stays

          if a; then b; fi
      - run: x "$Y"
`;
  assert.deepEqual(readYaml(text), {
    name: "A: b",
    on: { push: { branches: ["main"] }, schedule: [{ cron: "17 6 * * *" }], workflow_call: null },
    jobs: {
      a: {
        needs: ["b", "c"],
        permissions: {},
        if: "needs.b.outputs.version != ''",
        steps: [
          { uses: "a/b@v1", with: { path: "out/" } },
          { name: "Two", run: "one # stays\n\nif a; then b; fi" },
          { run: 'x "$Y"' },
        ],
      },
    },
  });
});

test("nothing fetches a stranger's program", () => {
  for (const line of [
    "npx tsc",
    "npx --yes a",
    "npm exec a",
    "uvx a",
    "cd a && npx b",
    "pnpm dlx a",
    'run("npx", [])',
  ]) {
    assert.equal(checkScript("a.sh", line).length, 1, line);
  }
  for (const line of ["# npx a", "npm run build", "echo npxa", "node_modules/.bin/tsc"]) {
    assert.deepEqual(checkScript("a.sh", line), [], line);
  }
  assert.match(wrong({ steps: "      - run: npx tsc" }), /stranger's program/);
  assert.equal(checkScript("stage-npm.sh", "npm install a", { handsOver: true }).length, 1);
  assert.deepEqual(checkScript("stage-npm.sh", 'npm stage publish "$tarball"', { handsOver: true }), []);
});

test("the test key environment stays read-only and on workflow_dispatch alone", () => {
  const published = (on, extra = "") => `name: Check
on:
  ${on}
permissions:
  contents: read
jobs:
  linux:
    runs-on: ubuntu-latest
    environment: published-packages
${extra}
    steps:
      - uses: actions/checkout@v7.0.1
        with:
          persist-credentials: false
      - run: npm install --global bun
`;
  const checkLock = "'.github/workflows/check-published.yml':";
  assert.deepEqual(checkWorkflow("check-published.yml", published("workflow_dispatch:"), checkLock), []);
  assert.match(
    checkWorkflow("check-published.yml", published("pull_request:\n  workflow_dispatch:"), checkLock).join("\n"),
    /workflow_dispatch/,
  );
  assert.match(
    checkWorkflow(
      "check-published.yml",
      published("workflow_dispatch:", "    permissions:\n      contents: write"),
      checkLock,
    ).join("\n"),
    /may write/,
  );
  assert.match(checkWorkflow("release.yml", published("workflow_dispatch:"), lock).join("\n"), /may write/);
});
