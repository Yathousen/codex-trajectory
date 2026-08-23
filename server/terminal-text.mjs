const UNSAFE_TERMINAL_CHARACTERS = /[\u007f-\u009f\u2028\u2029\p{Cf}]/gu;

export function terminalText(value) {
  return JSON.stringify(String(value)).replace(
    UNSAFE_TERMINAL_CHARACTERS,
    character => `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function terminalError(error) {
  return terminalText(error instanceof Error ? error.message : String(error));
}
