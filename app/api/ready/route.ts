import {
  isLaunchToken,
  LAUNCH_READY_HEADER,
  LAUNCH_READY_TOKEN_ENV,
} from "../../../server/launch-protocol.mjs";

export const dynamic = "force-dynamic";

export function GET(): Response {
  const token = process.env[LAUNCH_READY_TOKEN_ENV];
  const readyToken = typeof token === "string" && isLaunchToken(token) ? token : null;
  if (readyToken === null) {
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  return new Response(null, {
    status: 204,
    headers: {
      "Cache-Control": "no-store",
      [LAUNCH_READY_HEADER]: readyToken,
    },
  });
}
