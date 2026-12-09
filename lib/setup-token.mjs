const encoder = new TextEncoder();
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

/** Verify the operator-provisioned first-run secret without leaking length or character comparisons. */
export async function verifySetupToken(provided, expected) {
  if (typeof expected !== "string" || !TOKEN_PATTERN.test(expected)) return false;
  if (typeof provided !== "string" || !TOKEN_PATTERN.test(provided)) return false;
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(providedHash);
  const right = new Uint8Array(expectedHash);
  let difference = left.length ^ right.length;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}
