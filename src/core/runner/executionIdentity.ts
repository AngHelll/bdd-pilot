import * as crypto from "crypto";

/** `e` plus 16 lowercase hex digits. 64 bits from the platform CSPRNG. */
export const EXECUTION_ID_PATTERN = /^e[0-9a-f]{16}$/;

/**
 * Mints one execution id.
 * Collision odds among n ids are about n(n−1)/2^65. That is not absolute
 * uniqueness and it does not sign the bytes of a TRX.
 */
export function createExecutionId(): string {
  return `e${crypto.randomBytes(8).toString("hex")}`;
}

export function isExecutionId(value: string): boolean {
  return EXECUTION_ID_PATTERN.test(value);
}
