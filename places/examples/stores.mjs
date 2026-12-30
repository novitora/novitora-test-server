// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// Small stand-ins for the libraries of cloud stores, so that the README's examples run without the internet. examples.mjs
// puts them where the real ones would be, and stores.d.mts says what the real ones take and give. A store
// reads from the folder the example runs in, and what is saved goes into `stored/` there.
import { mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";

/** In two pieces, as from a network. */
const pieces = (key) => {
  const all = new Uint8Array(readFileSync(key));
  const half = Math.ceil(all.length / 2);
  return { size: all.length, stream: () => Readable.from([all.subarray(0, half), all.subarray(half)]) };
};
const save = async (key, stream) => {
  const got = [];
  for await (const one of stream) {
    if (!(one instanceof Uint8Array)) throw new TypeError(`a store takes bytes, and got ${typeof one}`);
    got.push(one);
  }
  const place = join("stored", key);
  mkdirSync(dirname(place), { recursive: true });
  await writeFile(place, Buffer.concat(got));
};

// Amazon S3: @aws-sdk/client-s3 and @aws-sdk/lib-storage
export class GetObjectCommand {
  constructor(input) {
    this.input = input;
  }
}
export class S3Client {
  async send({ input }) {
    const { size, stream } = pieces(input.Key);
    const Body = stream();
    return { Body: Object.assign(Body, { transformToWebStream: () => Readable.toWeb(Body) }), ContentLength: size };
  }
}
export class Upload {
  constructor({ client, params }) {
    if (!(client instanceof S3Client) || !params.Bucket) throw new TypeError("an upload needs a client and a bucket");
    this.params = params;
  }
  done() {
    return save(this.params.Key, this.params.Body);
  }
}

// Google Cloud Storage: @google-cloud/storage
export class Storage {
  bucket() {
    return {
      file: (key) => ({
        getMetadata: async () => [{ size: String(pieces(key).size) }],
        createReadStream: () => pieces(key).stream(),
        createWriteStream: () => {
          const got = [];
          return new Writable({
            write: (one, _, next) => next(void got.push(one)),
            final: (next) => save(key, got).then(() => next(), next),
          });
        },
      }),
    };
  }
}

// Azure Blob Storage: @azure/storage-blob
export class BlobServiceClient {
  static fromConnectionString(text) {
    if (!text) throw new TypeError("no connection string");
    return new BlobServiceClient();
  }
  getContainerClient() {
    return {
      getBlobClient: (key) => ({
        download: async () => {
          const { size, stream } = pieces(key);
          return { readableStreamBody: stream(), contentLength: size };
        },
      }),
      getBlockBlobClient: (key) => ({ uploadStream: (stream) => save(key, stream) }),
    };
  }
}

// What a Cloudflare Worker has: a bucket of R2 under the name that its settings give, and streams of a known length.
const fixed = new WeakSet();
export const env = {
  FILMS: {
    get: async (key) => {
      const { size, stream } = pieces(key);
      return { size, body: Readable.toWeb(stream()) };
    },
    put: async (key, stream) => {
      if (!fixed.has(stream)) throw new TypeError("R2 takes a stream only when it knows its length");
      await save(key, stream);
    },
  },
};
export class FixedLengthStream extends TransformStream {
  constructor(length) {
    let left = length;
    super({
      transform(one, to) {
        left -= one.byteLength;
        to.enqueue(one);
      },
      flush() {
        if (left !== 0) throw new TypeError(`${Math.abs(left)} bytes too ${left > 0 ? "few" : "many"}`);
      },
    });
    fixed.add(this.readable);
  }
}
