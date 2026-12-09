import { env } from "cloudflare:workers";
import { AuthError } from "@/lib/auth";

const MAX_AUTH_BODY_BYTES = 16 * 1024;

export async function requestBody(request: Request): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new AuthError("Передайте данные в формате JSON.", 415);
  }
  const declared = request.headers.get("content-length");
  if (declared && /^\\d+$/.test(declared) && Number(declared) > MAX_AUTH_BODY_BYTES) {
    throw new AuthError("Запрос слишком большой.", 413);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new AuthError("Передайте данные в формате JSON.", 400);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > MAX_AUTH_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new AuthError("Запрос слишком большой.", 413);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new AuthError("Передайте корректные данные в формате JSON.", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AuthError("Некорректные данные запроса.", 400);
  }
  return body as Record<string, unknown>;
}

export function authErrorResponse(error: unknown): Response {
  const status = error instanceof AuthError ? error.status : 500;
  const message = error instanceof Error ? error.message : "Ошибка сервера.";
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function setupRequired(): Promise<boolean> {
  if (!env.DB) throw new AuthError("Хранилище ещё не подключено. Попробуйте позже.", 503);
  const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM auth_credentials").first<{ count: number }>();
  return Number(row?.count || 0) === 0;
}
