import type { NextRequest } from "next/server";
import {
  BROWSER_CAPABILITY_HEADER,
  isExpectedBrowserRequest,
  isValidBrowserCapability,
  sourceEndpoint,
  SOURCE_TOKEN_HEADER,
  sourceToken,
} from "../../../lib/server/browser-auth";

const RESPONSE_HEADERS = [
  "accept-ranges",
  "cache-control",
  "content-length",
  "content-range",
  "content-type",
  "cross-origin-resource-policy",
  "referrer-policy",
  "retry-after",
  "vary",
  "x-content-type-options",
  "x-source-name",
] as const;

function textResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function proxySource(request: NextRequest): Promise<Response> {
  if (!isExpectedBrowserRequest(request)) return textResponse(403, "This local endpoint rejected the request origin.\n");
  if (!isValidBrowserCapability(request.headers.get(BROWSER_CAPABILITY_HEADER))) {
    return textResponse(401, "A valid local viewer capability is required.\n");
  }

  const endpoint = sourceEndpoint();
  const capability = sourceToken();
  if (!endpoint || !capability) return textResponse(503, "The local source is not configured.\n");

  const headers = new Headers({ [SOURCE_TOKEN_HEADER]: capability });
  const range = request.headers.get("range");
  if (range) headers.set("Range", range);

  let upstream: Response;
  try {
    upstream = await fetch(endpoint, {
      method: request.method,
      headers,
      cache: "no-store",
    });
  } catch {
    return textResponse(502, "The local source is unavailable.\n");
  }

  const responseHeaders = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  responseHeaders.set("Cache-Control", "no-store");

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export const GET = proxySource;
export const HEAD = proxySource;
