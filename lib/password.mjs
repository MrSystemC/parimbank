import { pbkdf2 } from "node:crypto";

/**
 * Derive a password key with Node.js PBKDF2 so Cloudflare Workers can retain
 * the existing 120,000-iteration credential format without Web Crypto's
 * lower PBKDF2 iteration ceiling.
 *
 * @param {string} password
 * @param {Uint8Array} salt
 * @param {number} iterations
 * @returns {Promise<Uint8Array>}
 */
export function derivePasswordBits(password, salt, iterations) {
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, iterations, 32, "sha256", (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(new Uint8Array(derivedKey));
    });
  });
}
