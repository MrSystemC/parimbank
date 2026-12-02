import { derivePasswordBits } from "../../lib/password.mjs";

const EXPECTED = "Qvq7m8qWjicPSuzRsxQpFxi2GGGxGFPUpGnAklRMmaU=";

export default {
  async fetch() {
    try {
      const salt = Uint8Array.from({ length: 16 }, (_, index) => index);
      const bits = await derivePasswordBits(
        "ParIMBA deterministic auth test",
        salt,
        120_000,
      );
      let binary = "";
      for (const byte of bits) binary += String.fromCharCode(byte);
      const actual = btoa(binary);
      const ok = actual === EXPECTED;

      return Response.json(
        { ok, iterations: 120_000, algorithm: "PBKDF2-SHA256" },
        { status: ok ? 200 : 500 },
      );
    } catch (error) {
      return Response.json(
        { ok: false, error: String(error) },
        { status: 500 },
      );
    }
  },
};
