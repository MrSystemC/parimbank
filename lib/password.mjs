const encoder = new TextEncoder();

/**
 * Derive the existing PBKDF2-HMAC-SHA256 256-bit password key using Web Crypto
 * HMAC operations. Workers caps PBKDF2 deriveBits at 100,000 iterations, so
 * implementing the RFC 8018 U-chain directly preserves the 120,000-iteration
 * credential format without invoking that capped operation.
 *
 * This implementation derives exactly one SHA-256 block (32 bytes), matching
 * the application's existing PBKDF2 output length.
 *
 * @param {string} password
 * @param {Uint8Array} salt
 * @param {number} iterations
 * @returns {Promise<Uint8Array>}
 */
export async function derivePasswordBits(password, salt, iterations) {
  if (!Number.isSafeInteger(iterations) || iterations < 1) {
    throw new RangeError("PBKDF2 iterations must be a positive safe integer.");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  // PBKDF2 block index INT_32_BE(1), appended to the salt.
  const firstInput = new Uint8Array(salt.byteLength + 4);
  firstInput.set(salt);
  firstInput[firstInput.length - 1] = 1;

  let u = new Uint8Array(await crypto.subtle.sign("HMAC", key, firstInput));
  const derivedKey = new Uint8Array(u);

  for (let iteration = 1; iteration < iterations; iteration += 1) {
    u = new Uint8Array(await crypto.subtle.sign("HMAC", key, u));
    for (let index = 0; index < derivedKey.length; index += 1) {
      derivedKey[index] ^= u[index];
    }
  }

  return derivedKey;
}
