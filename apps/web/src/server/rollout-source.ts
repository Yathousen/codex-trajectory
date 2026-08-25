import {
  closeSync,
  constants as fileConstants,
  fstatSync,
  lstatSync,
  openSync,
  read as readDescriptor,
  realpathSync,
} from "node:fs";
import { basename, resolve } from "node:path";

export const MAX_RANGE_BYTES = 1024 * 1024;
export const MAX_ACTIVE_STREAMS = 8;

const STREAM_READ_BYTES = 64 * 1024;
const SOURCE_STATE_NAME = "__codexTrajectoryRolloutSource";

interface PinnedRolloutSource {
  activeStreams: number;
  descriptor: number;
  name: string;
}

interface RolloutSourceGlobal {
  [SOURCE_STATE_NAME]?: PinnedRolloutSource;
}

export interface RolloutMetadata {
  name: string;
  size: number;
}

export interface PreparedRolloutRange extends RolloutMetadata {
  contentLength: number;
  end: number;
  ok: true;
  start: number;
  stream: ReadableStream<Uint8Array>;
}

export interface RolloutRangeFailure {
  contentRange?: string;
  message: string;
  ok: false;
  retryAfter?: string;
  status: 400 | 416 | 503;
}

export type RolloutRangeResult = PreparedRolloutRange | RolloutRangeFailure;

export class RolloutSourceConfigurationError extends Error {
  constructor(cause: unknown) {
    super("The configured rollout file is unavailable.", { cause });
    this.name = "RolloutSourceConfigurationError";
  }
}

function sourceGlobal(): RolloutSourceGlobal {
  return globalThis as typeof globalThis & RolloutSourceGlobal;
}

function configuredRolloutPath(): string {
  const value = process.env.CODEX_ROLLOUT_PATH;
  if (!value) throw new Error("CODEX_ROLLOUT_PATH is not configured.");
  return realpathSync(resolve(/* turbopackIgnore: true */ process.cwd(), value));
}

function openPinnedRollout(): PinnedRolloutSource {
  const rolloutPath = configuredRolloutPath();
  const expected = lstatSync(rolloutPath, { bigint: true });
  if (!expected.isFile()) throw new Error("The configured rollout path must resolve to a regular file.");

  const noFollow = fileConstants.O_NOFOLLOW ?? 0;
  const descriptor = openSync(rolloutPath, fileConstants.O_RDONLY | noFollow);
  try {
    const actual = fstatSync(descriptor, { bigint: true });
    // Windows path stats report dev=0 while fstat reports the volume serial number.
    const sameDevice = process.platform === "win32" || actual.dev === expected.dev;
    if (!actual.isFile() || !sameDevice || actual.ino !== expected.ino) {
      throw new Error("The configured rollout changed while it was being opened.");
    }
    return {
      activeStreams: 0,
      descriptor,
      name: basename(rolloutPath),
    };
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function getRolloutSource(): PinnedRolloutSource {
  const state = sourceGlobal();
  if (state[SOURCE_STATE_NAME]) return state[SOURCE_STATE_NAME];

  try {
    const source = openPinnedRollout();
    state[SOURCE_STATE_NAME] = source;
    return source;
  } catch (error) {
    throw new RolloutSourceConfigurationError(error);
  }
}

function currentSize(source: PinnedRolloutSource): number {
  const size = fstatSync(source.descriptor).size;
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error("The rollout size is outside the supported range.");
  }
  return size;
}

function readChunk(descriptor: number, position: number, length: number): Promise<Uint8Array> {
  const buffer = Buffer.allocUnsafe(length);
  return new Promise((resolveRead, rejectRead) => {
    readDescriptor(descriptor, buffer, 0, length, position, (error, bytesRead) => {
      if (error) {
        rejectRead(error);
        return;
      }
      resolveRead(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
    });
  });
}

function createPinnedRangeStream(
  source: PinnedRolloutSource,
  start: number,
  end: number,
): ReadableStream<Uint8Array> {
  let position = start;
  let released = false;

  const release = () => {
    if (released) return;
    released = true;
    source.activeStreams -= 1;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (position > end) {
        controller.close();
        release();
        return;
      }

      try {
        const length = Math.min(STREAM_READ_BYTES, end - position + 1);
        const chunk = await readChunk(source.descriptor, position, length);
        if (released) return;
        if (chunk.byteLength === 0) {
          controller.close();
          release();
          return;
        }
        position += chunk.byteLength;
        controller.enqueue(chunk);
      } catch (error) {
        if (released) return;
        release();
        controller.error(error);
      }
    },
    cancel() {
      release();
    },
  });
}

export function initializeRolloutSource(): void {
  getRolloutSource();
}

export function getRolloutMetadata(): RolloutMetadata {
  const source = getRolloutSource();
  return { name: source.name, size: currentSize(source) };
}

export function prepareRolloutRange(rangeHeader: string | null): RolloutRangeResult {
  const source = getRolloutSource();
  if (source.activeStreams >= MAX_ACTIVE_STREAMS) {
    return {
      message: "The local source is busy. Try again shortly.\n",
      ok: false,
      retryAfter: "1",
      status: 503,
    };
  }

  const size = currentSize(source);
  const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader ?? "");
  if (!match) {
    return {
      message: "A bounded byte Range header is required.\n",
      ok: false,
      status: 400,
    };
  }

  const start = Number(match[1]);
  const requestedEnd = Number(match[2]);
  if (!Number.isSafeInteger(start)
    || !Number.isSafeInteger(requestedEnd)
    || start > requestedEnd
    || start >= size) {
    return {
      contentRange: `bytes */${size}`,
      message: "The requested byte range is not available.\n",
      ok: false,
      status: 416,
    };
  }

  const end = Math.min(requestedEnd, size - 1);
  const contentLength = end - start + 1;
  if (contentLength > MAX_RANGE_BYTES) {
    return {
      contentRange: `bytes */${size}`,
      message: `Byte ranges may not exceed ${MAX_RANGE_BYTES} bytes.\n`,
      ok: false,
      status: 416,
    };
  }

  source.activeStreams += 1;
  return {
    contentLength,
    end,
    name: source.name,
    ok: true,
    size,
    start,
    stream: createPinnedRangeStream(source, start, end),
  };
}

export function resetRolloutSourceForTests(): void {
  const state = sourceGlobal();
  const source = state[SOURCE_STATE_NAME];
  if (!source) return;
  if (source.activeStreams !== 0) {
    throw new Error("Cannot reset the rollout source while range streams are active.");
  }
  closeSync(source.descriptor);
  delete state[SOURCE_STATE_NAME];
}
