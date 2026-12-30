#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Usage: node scripts/release/parts.mjs <release.json> <folder with the files that go out>
// Writes the list of parts (SPDX 2.3, JSON) of a release into that folder: the files with their checksums, and the image
// that our container stands on. Nothing else of others is inside, and nothing comes along when somebody installs a package.
// The same commit gives the same list. It needs only Node.js.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const OWN = "SPDXRef-Package-test-server";
const BASE = "SPDXRef-Package-base-image";

const packageOf = (SPDXID, { name, version, license, purl, ...more }) => ({
  SPDXID,
  name,
  versionInfo: version,
  downloadLocation: "NOASSERTION",
  filesAnalyzed: false,
  licenseConcluded: "NOASSERTION",
  licenseDeclared: license,
  copyrightText: "NOASSERTION",
  externalRefs: purl.map((one) => ({
    referenceCategory: "PACKAGE-MANAGER",
    referenceType: "purl",
    referenceLocator: one,
  })),
  ...more,
});

/** `files` are { name, bytes }, `base` is { image, digest }. */
export function listOfParts({ release, created, repository, files, base }) {
  const { package: name, version, commit } = release;
  const relation = (from, relationshipType, to) => ({
    spdxElementId: from,
    relationshipType,
    relatedSpdxElement: to,
  });
  const listed = files.map(({ name: fileName, bytes }, index) => ({
    SPDXID: `SPDXRef-File-${index + 1}`,
    fileName: `./${fileName}`,
    checksums: ["sha1", "sha256", "sha512"].map((one) => ({
      algorithm: one.toUpperCase(),
      checksumValue: createHash(one).update(bytes).digest("hex"),
    })),
    licenseConcluded: "NOASSERTION",
    copyrightText: "NOASSERTION",
  }));
  return {
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    SPDXID: "SPDXRef-DOCUMENT",
    name: `${basename(repository)}-${version}`,
    documentNamespace: `https://github.com/${repository}/releases/tag/v${version}/parts/${commit}`,
    creationInfo: { created, creators: ["Organization: Uptraff Ltd", "Tool: scripts/release/parts.mjs"] },
    packages: [
      packageOf(OWN, {
        name,
        version,
        license: "MIT",
        purl: [
          `pkg:npm/${name.replace("@", "%40")}@${version}`,
          `pkg:pypi/${basename(repository)}@${version.replace("-rc.", "rc")}`,
          `pkg:oci/${basename(repository)}?repository_url=ghcr.io/${repository}&tag=${version}`,
        ],
        downloadLocation: `git+https://github.com/${repository}.git@${commit}`,
        supplier: "Organization: Uptraff Ltd (api@novitora.com)",
        copyrightText: "Copyright (c) 2026 Uptraff Ltd",
      }),
      packageOf(BASE, {
        name: base.image,
        version: base.digest,
        license: "NOASSERTION",
        purl: [`pkg:oci/${basename(base.image)}@${encodeURIComponent(base.digest)}?repository_url=${base.image}`],
      }),
    ],
    files: listed,
    relationships: [
      relation("SPDXRef-DOCUMENT", "DESCRIBES", OWN),
      ...listed.map((one) => relation(OWN, "GENERATES", one.SPDXID)),
      ...listed
        .filter((one) => one.fileName.endsWith(".image.json"))
        .map((one) => relation(one.SPDXID, "DEPENDS_ON", BASE)),
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [releaseFile, folder] = process.argv.slice(2);
  if (!folder) {
    console.error("usage: parts.mjs <release.json> <folder with the files that go out>");
    process.exit(1);
  }
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const release = read(releaseFile);
  const { repository } = read("scripts/release/about.json");
  const list = listOfParts({
    release,
    created: `${new Date(release.commit_time * 1000).toISOString().slice(0, 19)}Z`,
    repository,
    files: readdirSync(folder)
      .sort()
      .map((name) => ({ name, bytes: readFileSync(join(folder, name)) })),
    base: read("for-docker/base.json"),
  });
  const name = `${basename(repository)}-${release.version}.spdx.json`;
  writeFileSync(join(folder, name), `${JSON.stringify(list, null, 2)}\n`);
  console.log(`parts: ${name}, ${list.files.length} files`);
}
