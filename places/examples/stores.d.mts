// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Uptraff Ltd (Novitora). Licensed under the MIT License (see LICENSE).
// What the README's examples use of the real libraries, with their types: also what can be missing there is `undefined` here.
import type { Readable, Writable } from "node:stream";

export class GetObjectCommand {
  constructor(input: { Bucket: string | undefined; Key: string | undefined });
  readonly input: { Bucket: string | undefined; Key: string | undefined };
}
/** Which of the three it is depends on where the program runs. */
type S3Body = (Readable | ReadableStream | Blob) & { transformToWebStream(): ReadableStream };
export class S3Client {
  constructor(settings?: { region?: string; endpoint?: string });
  send(command: GetObjectCommand): Promise<{ Body?: S3Body; ContentLength?: number }>;
}
export class Upload {
  constructor(options: {
    client: S3Client;
    params: {
      Bucket: string | undefined;
      Key: string | undefined;
      Body?: ReadableStream | Readable | Uint8Array | string;
    };
  });
  done(): Promise<unknown>;
}

interface GoogleFile {
  getMetadata(): Promise<[{ size?: string | number }]>;
  createReadStream(): Readable;
  createWriteStream(): Writable;
}
export class Storage {
  bucket(name: string): { file(name: string): GoogleFile };
}

export class BlobServiceClient {
  static fromConnectionString(text: string): BlobServiceClient;
  getContainerClient(name: string): {
    getBlobClient(name: string): {
      download(): Promise<{ readableStreamBody?: NodeJS.ReadableStream; contentLength?: number }>;
    };
    getBlockBlobClient(name: string): { uploadStream(stream: Readable): Promise<unknown> };
  };
}

export const env: {
  FILMS: {
    get(key: string): Promise<{ readonly size: number; readonly body: ReadableStream<Uint8Array> } | null>;
    put(key: string, stream: ReadableStream<Uint8Array>): Promise<unknown>;
  };
};
export class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number | bigint);
}
