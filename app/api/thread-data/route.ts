import type { NextRequest } from "next/server";
import {
  BROWSER_CAPABILITY_HEADER,
  isExpectedBrowserRequest,
  isValidBrowserCapability,
} from "../../../lib/server/browser-auth";
import {
  getRolloutMetadata,
  prepareRolloutRange,
  RolloutSourceConfigurationError,
} from "../../../lib/server/rollout-source";
import { terminalError } from "../../../server/local-launch-security.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function securityHeaders(): Headers {
  return new Headers({
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "Vary": "Sec-Fetch-Site",
    "X-Content-Type-Options": "nosniff",
  });
}

function textResponse(status: number, message: string, additionalHeaders?: HeadersInit): Response {
  const headers = securityHeaders();
  headers.set("Content-Length", String(Buffer.byteLength(message)));
  headers.set("Content-Type", "text/plain; charset=utf-8");
  if (additionalHeaders) {
    for (const [name, value] of new Headers(additionalHeaders)) headers.set(name, value);
  }
  return new Response(message, { status, headers });
}

function sourceHeaders(contentLength: number, sourceName: string): Headers {
  const headers = securityHeaders();
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(contentLength));
  headers.set("Content-Type", "application/x-ndjson; charset=utf-8");
  headers.set("X-Source-Name", encodeURIComponent(sourceName));
  return headers;
}

function rejectedRequest(request: NextRequest): Response | null {
  if (!isExpectedBrowserRequest(request)) {
    return textResponse(403, "This local endpoint rejected the request origin.\n");
  }
  if (!isValidBrowserCapability(request.headers.get(BROWSER_CAPABILITY_HEADER))) {
    return textResponse(401, "A valid local viewer capability is required.\n");
  }
  return null;
}

function sourceErrorResponse(error: unknown): Response {
  console.error("Unable to serve the Codex rollout:", terminalError(error));
  if (error instanceof RolloutSourceConfigurationError) {
    return textResponse(503, "The local source is not configured.\n");
  }
  return textResponse(500, "The rollout file is no longer readable.\n");
}

export function HEAD(request: NextRequest): Response {
  const rejected = rejectedRequest(request);
  if (rejected) return rejected;

  try {
    const metadata = getRolloutMetadata();
    return new Response(null, {
      status: 200,
      headers: sourceHeaders(metadata.size, metadata.name),
    });
  } catch (error) {
    return sourceErrorResponse(error);
  }
}

export function GET(request: NextRequest): Response {
  const rejected = rejectedRequest(request);
  if (rejected) return rejected;

  try {
    const range = prepareRolloutRange(request.headers.get("range"));
    if (!range.ok) {
      const headers = new Headers();
      if (range.contentRange) headers.set("Content-Range", range.contentRange);
      if (range.retryAfter) headers.set("Retry-After", range.retryAfter);
      return textResponse(range.status, range.message, headers);
    }

    const headers = sourceHeaders(range.contentLength, range.name);
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${range.size}`);
    return new Response(range.stream, { status: 206, headers });
  } catch (error) {
    return sourceErrorResponse(error);
  }
}
