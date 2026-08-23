import {
  isLaunchToken,
  LAUNCH_READY_HEADER,
  LAUNCH_READY_TOKEN_ENV,
  terminalError,
} from "../../../server/local-launch-security.mjs";
import { initializeRolloutSource } from "../../../lib/server/rollout-source";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

let initializationErrorReported = false;

export function GET(): Response {
  const token = process.env[LAUNCH_READY_TOKEN_ENV];
  const readyToken = typeof token === "string" && isLaunchToken(token) ? token : null;
  if (readyToken === null) {
    return new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  try {
    initializeRolloutSource();
    initializationErrorReported = false;
  } catch (error) {
    if (!initializationErrorReported) {
      initializationErrorReported = true;
      console.error("Unable to open the configured Codex rollout:", terminalError(error));
    }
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
