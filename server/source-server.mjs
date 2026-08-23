import {
  closeSync,
  constants as fileConstants,
  fstatSync,
  lstatSync,
  openSync,
  read as readDescriptor,
} from "node:fs";
import { createServer } from "node:http";
import { basename } from "node:path";
import { pipeline, Readable } from "node:stream";
import { timingSafeEqual } from "node:crypto";
import { terminalError } from "./terminal-text.mjs";

export const MAX_RANGE_BYTES = 1024 * 1024;
export const MAX_ACTIVE_STREAMS = 8;
export const MAX_CONNECTIONS = 32;
const REQUEST_TIMEOUT_MS = 15_000;
const HEADERS_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_TIMEOUT_MS = 2_000;
const MAX_REQUESTS_PER_SOCKET = 100;
const SOURCE_TOKEN_HEADER = "x-codex-trajectory-token";
const STREAM_READ_BYTES = 64 * 1024;

function securityHeaders() {
  return {
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "Vary": "Sec-Fetch-Site",
    "X-Content-Type-Options": "nosniff",
  };
}

function sendText(response, statusCode, message, headers = {}) {
  response.writeHead(statusCode, {
    ...securityHeaders(),
    ...headers,
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(message),
  });
  response.end(message);
}

function sendAuthorizationError(response) {
  response.writeHead(401, securityHeaders());
  response.end();
}

function sourceHeaders(contentLength, sourceName) {
  return {
    ...securityHeaders(),
    "Accept-Ranges": "bytes",
    "Content-Length": contentLength,
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "X-Source-Name": encodeURIComponent(sourceName),
  };
}

function sendRangeError(response, size, message) {
  sendText(response, 416, message, { "Content-Range": `bytes */${size}` });
}

function safeTokenMatch(candidate, expected) {
  if (typeof candidate !== "string") return false;
  const candidateBytes = Buffer.from(candidate);
  const expectedBytes = Buffer.from(expected);
  return candidateBytes.length === expectedBytes.length && timingSafeEqual(candidateBytes, expectedBytes);
}

function isLoopbackHost(value) {
  if (typeof value !== "string") return false;
  const match = /^127\.0\.0\.1(?::([1-9]\d{0,4}))?$/.exec(value);
  return match !== null && (match[1] === undefined || Number(match[1]) <= 65_535);
}

function isLoopbackOrigin(value) {
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  try {
    const origin = new URL(value);
    return origin.protocol === "http:"
      && origin.hostname === "127.0.0.1"
      && origin.username === ""
      && origin.password === ""
      && origin.origin === value;
  } catch {
    return false;
  }
}

function openPinnedRollout(rolloutPath) {
  const expected = lstatSync(rolloutPath, { bigint: true });
  if (!expected.isFile()) throw new Error("The configured rollout path must resolve to a regular file.");

  const noFollow = fileConstants.O_NOFOLLOW ?? 0;
  const descriptor = openSync(rolloutPath, fileConstants.O_RDONLY | noFollow);
  try {
    const actual = fstatSync(descriptor, { bigint: true });
    if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino) {
      throw new Error("The configured rollout changed while it was being opened.");
    }
    return descriptor;
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function createPinnedRangeStream(descriptor, start, end) {
  let position = start;
  let reading = false;
  let pendingDestroy = null;

  return new Readable({
    read(requestedBytes) {
      if (reading) return;
      if (position > end) {
        this.push(null);
        return;
      }

      reading = true;
      const length = Math.min(requestedBytes || STREAM_READ_BYTES, STREAM_READ_BYTES, end - position + 1);
      const buffer = Buffer.allocUnsafe(length);
      readDescriptor(descriptor, buffer, 0, length, position, (error, bytesRead) => {
        reading = false;
        if (pendingDestroy) {
          const finishDestroy = pendingDestroy;
          pendingDestroy = null;
          finishDestroy(error);
          return;
        }
        if (error) {
          this.destroy(error);
          return;
        }
        if (bytesRead === 0) {
          this.push(null);
          return;
        }

        position += bytesRead;
        this.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
      });
    },
    destroy(error, callback) {
      if (!reading) {
        callback(error);
        return;
      }
      pendingDestroy = readError => callback(error ?? readError);
    },
  });
}

export function createCodexSourceServer({
  rolloutPath,
  sourceToken,
  maxRangeBytes = MAX_RANGE_BYTES,
  maxActiveStreams = MAX_ACTIVE_STREAMS,
  maxConnections = MAX_CONNECTIONS,
}) {
  if (!Number.isSafeInteger(maxRangeBytes) || maxRangeBytes < 1) {
    throw new Error("maxRangeBytes must be a positive safe integer.");
  }
  if (!Number.isSafeInteger(maxActiveStreams) || maxActiveStreams < 1) {
    throw new Error("maxActiveStreams must be a positive safe integer.");
  }
  if (!Number.isSafeInteger(maxConnections) || maxConnections < 1) {
    throw new Error("maxConnections must be a positive safe integer.");
  }
  if (typeof sourceToken !== "string" || sourceToken.length < 32) {
    throw new Error("sourceToken must be at least 32 characters.");
  }

  const sourceName = basename(rolloutPath);
  const rolloutDescriptor = openPinnedRollout(rolloutPath);
  let activeStreams = 0;
  let descriptorClosed = false;
  let serverClosed = false;

  const closeDescriptorWhenIdle = () => {
    if (descriptorClosed || !serverClosed || activeStreams !== 0) return;
    descriptorClosed = true;
    closeSync(rolloutDescriptor);
  };

  const server = createServer((request, response) => {
    try {
      if (!isLoopbackHost(request.headers.host)
        || !isLoopbackOrigin(request.headers.origin)
        || request.headers["sec-fetch-site"] === "cross-site") {
        sendText(response, 403, "This local endpoint rejected the request origin.\n");
        return;
      }

      const url = new URL(request.url || "/", "http://127.0.0.1");
      if (url.pathname === "/health" && request.method === "GET") {
        sendText(response, 200, "ok\n");
        return;
      }

      if (url.pathname !== "/thread-data") {
        sendText(response, 404, "Not found.\n");
        return;
      }

      if (!safeTokenMatch(request.headers[SOURCE_TOKEN_HEADER], sourceToken)) {
        sendAuthorizationError(response);
        return;
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        sendText(response, 405, "Only GET and HEAD are supported.\n", { Allow: "GET, HEAD" });
        return;
      }

      if (request.method === "GET" && activeStreams >= maxActiveStreams) {
        sendText(response, 503, "The local source is busy. Try again shortly.\n", { "Retry-After": "1" });
        return;
      }

      const { size } = fstatSync(rolloutDescriptor);
      if (request.method === "HEAD") {
        response.writeHead(200, sourceHeaders(size, sourceName));
        response.end();
        return;
      }

      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || "");
      if (!match) {
        sendText(response, 400, "A bounded byte Range header is required.\n");
        return;
      }

      const start = Number(match[1]);
      const requestedEnd = Number(match[2]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start > requestedEnd || start >= size) {
        sendRangeError(response, size, "The requested byte range is not available.\n");
        return;
      }

      const end = Math.min(requestedEnd, size - 1);
      const contentLength = end - start + 1;
      if (contentLength > maxRangeBytes) {
        sendRangeError(response, size, `Byte ranges may not exceed ${maxRangeBytes} bytes.\n`);
        return;
      }
      activeStreams += 1;
      response.writeHead(206, {
        ...sourceHeaders(contentLength, sourceName),
        "Content-Range": `bytes ${start}-${end}/${size}`,
      });
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        activeStreams -= 1;
        closeDescriptorWhenIdle();
      };
      try {
        const stream = createPinnedRangeStream(rolloutDescriptor, start, end);
        pipeline(stream, response, error => {
          release();
          if (error && !response.destroyed) response.destroy(error);
        });
      } catch (error) {
        release();
        throw error;
      }
    } catch (error) {
      console.error("Unable to serve the Codex rollout:", terminalError(error));
      if (!response.headersSent) sendText(response, 500, "The rollout file is no longer readable.\n");
      else response.destroy();
    }
  });

  server.maxConnections = maxConnections;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.maxRequestsPerSocket = MAX_REQUESTS_PER_SOCKET;
  server.setTimeout(REQUEST_TIMEOUT_MS, socket => socket.destroy());
  server.on("close", () => {
    serverClosed = true;
    closeDescriptorWhenIdle();
  });

  return server;
}
