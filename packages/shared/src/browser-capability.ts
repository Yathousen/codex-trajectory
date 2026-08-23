export const BROWSER_CAPABILITY_HEADER = "x-codex-trajectory-browser";
export const BROWSER_CAPABILITY_STORAGE_KEY = "codex_trajectory_browser_capability";

const BROWSER_CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

export function isBrowserCapabilityFormat(value: string | null | undefined): value is string {
  return BROWSER_CAPABILITY_PATTERN.test(value ?? "");
}
