export const LAUNCH_READY_PATH = "/api/ready";
export const LAUNCH_READY_HEADER = "x-codex-trajectory-ready";
export const LAUNCH_READY_TOKEN_ENV = "CODEX_TRAJECTORY_READY_TOKEN";
export const UI_HOST_ENV = "CODEX_TRAJECTORY_UI_HOST";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const UI_HOST_PATTERN = /^codex-[a-f0-9]{32}\.localhost$/;
const UNSAFE_TERMINAL_CHARACTERS = /[\u007f-\u009f\u2028\u2029\p{Cf}]/gu;

export function isLaunchToken(value) {
  return TOKEN_PATTERN.test(value || "");
}

export function isUiHostname(value) {
  return UI_HOST_PATTERN.test(value || "");
}

export function terminalText(value) {
  return JSON.stringify(String(value)).replace(
    UNSAFE_TERMINAL_CHARACTERS,
    character => `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function terminalError(error) {
  return terminalText(error instanceof Error ? error.message : String(error));
}
