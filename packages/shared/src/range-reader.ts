import { classifyCodexRecord } from "./classify";
import {
  BROWSER_CAPABILITY_HEADER,
  isBrowserCapabilityFormat,
} from "./browser-capability";
import { cleanInlineText } from "./text";
import type { ByteRange, RawCodexRecord, SourceMetadata, TrajectoryEvent } from "./types";

export const SOURCE_ENDPOINT = "/api/thread-data";
export const DEFAULT_PAGE_SIZE = 80;
export const DEFAULT_MAX_RECORD_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_PAGE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_PAGE_SCAN_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_APPEND_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_APPEND_RECORDS = 1_000;
const CHUNK_SIZE = 384 * 1024;
const MAX_RANGE_REQUEST_BYTES = 1024 * 1024;

interface QueuedLine {
  bytes: Uint8Array | null;
  ref: ByteRange;
  error?: string;
}

export interface RangeReaderOptions {
  browserCapability: string;
  maxRecordBytes?: number;
  maxPageBytes?: number;
  maxPageScanBytes?: number;
  maxAppendBytes?: number;
  maxAppendRecords?: number;
}

const decoder = new TextDecoder("utf-8");

export function chronologicalOlderPage(
  newestFirstPage: readonly TrajectoryEvent[],
): TrajectoryEvent[] {
  return [...newestFirstPage].reverse();
}

function decodeHeader(value: string | null, fallback: string): string {
  if (!value) return fallback;
  try {
    return cleanInlineText(decodeURIComponent(value), 255) || fallback;
  } catch {
    return fallback;
  }
}

function joinBytes(parts: readonly Uint8Array[], maxBytes = Number.MAX_SAFE_INTEGER): Uint8Array {
  if (parts.length === 0) return new Uint8Array(0);
  const size = parts.reduce((total, part) => total + part.length, 0);
  if (size > maxBytes) throw new Error(`Record exceeds the ${maxBytes} byte limit`);
  if (parts.length === 1) return parts[0] ?? new Uint8Array(0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function positiveSafeInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer`);
  }
  return value;
}

function browserHeaders(browserCapability: string, headers?: HeadersInit): Headers {
  if (!isBrowserCapabilityFormat(browserCapability)) {
    throw new Error("browserCapability must be a 32 to 256 character URL-safe secret");
  }
  const result = new Headers(headers);
  result.set(BROWSER_CAPABILITY_HEADER, browserCapability);
  return result;
}

function parseLine(line: QueuedLine): TrajectoryEvent {
  if (line.error || line.bytes === null) {
    return classifyCodexRecord({
      type: "parse_error",
      payload: { type: "parse_error", message: line.error ?? "Record is unavailable" },
    }, line.ref, true);
  }

  let bytes = line.bytes;
  if (bytes[bytes.length - 1] === 13) bytes = bytes.subarray(0, bytes.length - 1);

  try {
    const value = JSON.parse(decoder.decode(bytes)) as unknown;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("JSONL records must be objects");
    }
    return classifyCodexRecord(value as RawCodexRecord, line.ref, false);
  } catch (error) {
    return classifyCodexRecord({
      type: "parse_error",
      payload: { type: "parse_error", message: error instanceof Error ? error.message : String(error) },
    }, line.ref, true);
  }
}

async function readSingleRange(
  endpoint: string,
  browserCapability: string,
  start: number,
  endExclusive: number,
): Promise<Uint8Array> {
  if (endExclusive <= start) return new Uint8Array(0);
  const response = await fetch(endpoint, {
    cache: "no-store",
    headers: browserHeaders(browserCapability, { Range: `bytes=${start}-${endExclusive - 1}` }),
  });
  if (response.status !== 206) throw new Error(`Byte-range request returned HTTP ${response.status}`);

  const result = new Uint8Array(await response.arrayBuffer());
  if (result.length !== endExclusive - start) {
    throw new Error(`Expected ${endExclusive - start} bytes but received ${result.length}`);
  }
  return result;
}

async function readRange(
  endpoint: string,
  browserCapability: string,
  start: number,
  endExclusive: number,
  maxBytes = Number.MAX_SAFE_INTEGER,
): Promise<Uint8Array> {
  if (endExclusive - start > maxBytes) throw new Error(`Record exceeds the ${maxBytes} byte limit`);
  const parts: Uint8Array[] = [];
  for (let cursor = start; cursor < endExclusive; cursor += MAX_RANGE_REQUEST_BYTES) {
    const chunkEnd = Math.min(endExclusive, cursor + MAX_RANGE_REQUEST_BYTES);
    parts.push(await readSingleRange(endpoint, browserCapability, cursor, chunkEnd));
  }
  return joinBytes(parts, maxBytes);
}

export async function fetchSourceMetadata(
  browserCapability: string,
  endpoint = SOURCE_ENDPOINT,
): Promise<SourceMetadata> {
  const response = await fetch(endpoint, {
    method: "HEAD",
    cache: "no-store",
    headers: browserHeaders(browserCapability),
  });
  if (!response.ok) throw new Error(`Source metadata returned HTTP ${response.status}`);
  const size = Number(response.headers.get("Content-Length"));
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("The source did not provide a valid Content-Length header");

  return {
    endpoint,
    name: decodeHeader(response.headers.get("X-Source-Name"), "Codex rollout.jsonl"),
    initialSize: size,
    currentSize: size,
  };
}

export async function fetchRecord(
  browserCapability: string,
  endpoint: string,
  ref: ByteRange,
  maxRecordBytes = DEFAULT_MAX_RECORD_BYTES,
): Promise<RawCodexRecord> {
  const bytes = await readRange(endpoint, browserCapability, ref.start, ref.end, maxRecordBytes);
  return JSON.parse(decoder.decode(bytes).replace(/\r$/, "")) as RawCodexRecord;
}

export class CodexRangeReader {
  private readonly endpoint: string;
  private readonly browserCapability: string;
  private readonly initialSize: number;
  private readonly maxRecordBytes: number;
  private readonly maxPageBytes: number;
  private readonly maxPageScanBytes: number;
  private readonly maxAppendBytes: number;
  private readonly maxAppendRecords: number;
  private olderOffset: number;
  private pendingParts: Uint8Array[] = [];
  private pendingBytes = 0;
  private pendingOversized = false;
  private pendingEnd: number;
  private olderQueue: QueuedLine[] = [];
  private olderQueueBytes = 0;
  private olderComplete = false;
  private tailOffset: number;
  private tailParts: Uint8Array[] = [];
  private tailBytes = 0;
  private tailOversized = false;
  private tailPendingStart: number;
  private initialTailInspected = false;
  private initialTailUnterminated = false;

  constructor(source: SourceMetadata, options: RangeReaderOptions) {
    const maxRecordBytes = positiveSafeInteger(
      options.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES,
      "maxRecordBytes",
    );
    const maxPageBytes = positiveSafeInteger(
      options.maxPageBytes ?? DEFAULT_MAX_PAGE_BYTES,
      "maxPageBytes",
    );
    if (maxPageBytes < maxRecordBytes) {
      throw new Error("maxPageBytes must be greater than or equal to maxRecordBytes");
    }
    if (!isBrowserCapabilityFormat(options.browserCapability)) {
      throw new Error("browserCapability must be a 32 to 256 character URL-safe secret");
    }
    this.endpoint = source.endpoint;
    this.browserCapability = options.browserCapability;
    this.initialSize = source.initialSize;
    this.maxRecordBytes = maxRecordBytes;
    this.maxPageBytes = maxPageBytes;
    this.maxPageScanBytes = positiveSafeInteger(
      options.maxPageScanBytes ?? DEFAULT_MAX_PAGE_SCAN_BYTES,
      "maxPageScanBytes",
    );
    this.maxAppendBytes = positiveSafeInteger(
      options.maxAppendBytes ?? DEFAULT_MAX_APPEND_BYTES,
      "maxAppendBytes",
    );
    this.maxAppendRecords = positiveSafeInteger(
      options.maxAppendRecords ?? DEFAULT_MAX_APPEND_RECORDS,
      "maxAppendRecords",
    );
    this.olderOffset = source.initialSize;
    this.pendingEnd = source.initialSize;
    this.tailOffset = source.initialSize;
    this.tailPendingStart = source.initialSize;
    this.olderComplete = source.initialSize === 0;
  }

  get hasOlder(): boolean {
    return this.olderQueue.length > 0 || !this.olderComplete;
  }

  get bytesReadFromInitialTail(): number {
    return this.initialSize - this.olderOffset;
  }

  get knownTailOffset(): number {
    return this.tailOffset;
  }

  async readOlderPage(limit = DEFAULT_PAGE_SIZE): Promise<TrajectoryEvent[]> {
    const pageLimit = Math.min(positiveSafeInteger(limit, "limit"), DEFAULT_PAGE_SIZE);
    let scannedBytes = 0;
    while (
      this.olderQueue.length < pageLimit
      && this.olderQueueBytes < this.maxPageBytes
      && !this.olderComplete
      && scannedBytes < this.maxPageScanBytes
    ) {
      const remainingScanBytes = this.maxPageScanBytes - scannedBytes;
      scannedBytes += await this.readPreviousChunk(remainingScanBytes, pageLimit);
    }

    const lines: QueuedLine[] = [];
    let pageBytes = 0;
    while (lines.length < pageLimit && this.olderQueue.length > 0) {
      const next = this.olderQueue[0];
      const nextBytes = next?.bytes?.byteLength ?? 0;
      if (lines.length > 0 && pageBytes + nextBytes > this.maxPageBytes) break;
      const line = this.olderQueue.shift();
      if (!line) break;
      this.olderQueueBytes -= nextBytes;
      pageBytes += nextBytes;
      lines.push(line);
    }
    return lines.map(parseLine);
  }

  async readAppended(endExclusive: number): Promise<TrajectoryEvent[]> {
    if (!Number.isSafeInteger(endExclusive) || endExclusive < this.tailOffset) {
      throw new Error("endExclusive must be a safe integer at or after the current tail offset");
    }
    const lines: QueuedLine[] = [];
    const boundedEnd = Math.min(endExclusive, this.tailOffset + this.maxAppendBytes);
    while (this.tailOffset < boundedEnd) {
      const chunkStart = this.tailOffset;
      const chunkEnd = Math.min(boundedEnd, chunkStart + CHUNK_SIZE);
      const chunk = await readRange(this.endpoint, this.browserCapability, chunkStart, chunkEnd);
      let segmentStart = 0;

      for (let index = 0; index < chunk.length; index += 1) {
        if (chunk[index] !== 10) continue;
        this.appendTailSegment(chunk.subarray(segmentStart, index));
        this.finishTailLine(chunkStart + index, lines);
        segmentStart = index + 1;
        if (lines.length >= this.maxAppendRecords) {
          this.tailOffset = chunkStart + segmentStart;
          return lines.map(parseLine);
        }
      }

      this.appendTailSegment(chunk.subarray(segmentStart));
      this.tailOffset = chunkEnd;
    }
    return lines.map(parseLine);
  }

  private appendTailSegment(segment: Uint8Array): void {
    if (!segment.length || this.tailOversized) return;
    if (this.tailBytes + segment.length > this.maxRecordBytes) {
      this.tailParts = [];
      this.tailBytes = 0;
      this.tailOversized = true;
      return;
    }
    this.tailParts.push(segment.slice());
    this.tailBytes += segment.length;
  }

  private finishTailLine(end: number, lines: QueuedLine[]): void {
    const ref = { start: this.tailPendingStart, end };
    if (this.tailOversized) {
      lines.push({ bytes: null, ref, error: this.oversizedMessage() });
    } else if (this.tailBytes > 0) {
      lines.push({ bytes: joinBytes(this.tailParts, this.maxRecordBytes), ref });
    }
    this.tailParts = [];
    this.tailBytes = 0;
    this.tailOversized = false;
    this.tailPendingStart = end + 1;
  }

  private async readPreviousChunk(maxScanBytes: number, queueTarget: number): Promise<number> {
    const chunkEnd = this.olderOffset;
    const chunkStart = Math.max(0, chunkEnd - Math.min(CHUNK_SIZE, maxScanBytes));
    const bytes = await readRange(this.endpoint, this.browserCapability, chunkStart, chunkEnd);
    this.olderOffset = chunkStart;
    if (!this.initialTailInspected && chunkEnd === this.initialSize) {
      this.initialTailInspected = true;
      this.initialTailUnterminated = bytes.length > 0 && bytes[bytes.length - 1] !== 10;
    }

    let segmentEnd = bytes.length;
    for (let index = bytes.length - 1; index >= 0; index -= 1) {
      if (bytes[index] !== 10) continue;
      const segment = bytes.subarray(index + 1, segmentEnd);
      this.finishOlderLine(segment, { start: chunkStart + index + 1, end: this.pendingEnd });
      this.pendingEnd = chunkStart + index;
      segmentEnd = index;
      if (this.olderQueue.length >= queueTarget || this.olderQueueBytes >= this.maxPageBytes) {
        this.olderOffset = chunkStart + index;
        return bytes.length;
      }
    }

    if (segmentEnd > 0) this.prependOlderSegment(bytes.subarray(0, segmentEnd));
    if (this.olderOffset !== 0) return bytes.length;

    this.olderComplete = true;
    this.finishOlderLine(new Uint8Array(0), { start: 0, end: this.pendingEnd });
    return bytes.length;
  }

  private prependOlderSegment(segment: Uint8Array): void {
    if (!segment.length || this.pendingOversized) return;
    if (this.pendingBytes + segment.length > this.maxRecordBytes) {
      this.pendingParts = [];
      this.pendingBytes = 0;
      this.pendingOversized = true;
      return;
    }
    this.pendingParts.unshift(segment.slice());
    this.pendingBytes += segment.length;
  }

  private finishOlderLine(segment: Uint8Array, ref: ByteRange): void {
    const totalBytes = this.pendingBytes + segment.length;
    const isInitialTail = this.initialTailUnterminated && ref.end === this.initialSize;
    if (this.pendingOversized || totalBytes > this.maxRecordBytes) {
      this.olderQueue.push({ bytes: null, ref, error: this.oversizedMessage() });
      if (isInitialTail) this.seedInitialTail(null, ref.start);
    } else if (totalBytes > 0) {
      const parts = segment.length ? [segment, ...this.pendingParts] : this.pendingParts;
      const bytes = joinBytes(parts, this.maxRecordBytes);
      this.olderQueue.push({ bytes, ref });
      this.olderQueueBytes += bytes.byteLength;
      if (isInitialTail) this.seedInitialTail(bytes, ref.start);
    }
    this.pendingParts = [];
    this.pendingBytes = 0;
    this.pendingOversized = false;
  }

  private seedInitialTail(bytes: Uint8Array | null, start: number): void {
    this.initialTailUnterminated = false;
    if (this.tailOffset !== this.initialSize) return;
    this.tailPendingStart = start;
    this.tailParts = bytes === null ? [] : [bytes.slice()];
    this.tailBytes = bytes?.byteLength ?? 0;
    this.tailOversized = bytes === null;
  }

  private oversizedMessage(): string {
    return `Record exceeds the ${this.maxRecordBytes} byte limit`;
  }
}
