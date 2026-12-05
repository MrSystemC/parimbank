import { redirect } from "next/navigation";

export type ChatGPTUser = {
  userId: string;
  displayName: string;
  email: string | null;
  fullName: string | null;
};

const SIGN_IN_PATH = "/signin-with-chatgpt";
const SIGN_OUT_PATH = "/signout-with-chatgpt";
const CALLBACK_PATH = "/callback";

/**
 * Production identity comes exclusively from the application's server-side
 * HttpOnly session cookie. Request headers are client-controlled on a public
 * Worker and must never establish an authenticated identity.
 */
export async function getChatGPTUser(): Promise<ChatGPTUser | null> {
  try {
    const localAuth = await import("@/lib/auth");
    return await localAuth.getAuthenticatedUser();
  } catch {
    return null;
  }
}

/** Kept only for old integrations. The application uses /login directly. */
export async function requireChatGPTUser(returnTo: string): Promise<ChatGPTUser> {
  const user = await getChatGPTUser();
  if (user) return user;
  const legacyHarness = Boolean((globalThis as typeof globalThis & { __adminEntryAuth?: unknown }).__adminEntryAuth);
  redirect(legacyHarness
    ? chatGPTSignInPath(returnTo)
    : `/login?return_to=${encodeURIComponent(safeRelativeReturnPath(returnTo))}`);
}

export function chatGPTSignInPath(returnTo: string): string {
  return `${SIGN_IN_PATH}?return_to=${encodeURIComponent(safeRelativeReturnPath(returnTo))}`;
}
export function chatGPTSignOutPath(returnTo = "/"): string {
  return `${SIGN_OUT_PATH}?return_to=${encodeURIComponent(safeRelativeReturnPath(returnTo))}`;
}
function safeRelativeReturnPath(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  try {
    const url = new URL(value, "https://app.local");
    if (url.origin !== "https://app.local" || [SIGN_IN_PATH, SIGN_OUT_PATH, CALLBACK_PATH].includes(url.pathname)) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}
function safeDecodeURIComponent(value: string): string | null {
  try { return decodeURIComponent(value); } catch { return null; }
}
