// Thin fetch wrapper. credentials:"include" sends the httpOnly session cookie.
const BASE = "/api";

// A late response from a previous identity cannot invalidate a new login.
// Only the notification crosses tabs. Credentials stay in the HttpOnly cookie.
let generation = 0;
const changes = new EventTarget();
let channel: BroadcastChannel | undefined;
export const sessionVersion = () => generation;

export function invalidateSession() {
  generation++;
  changes.dispatchEvent(new Event("invalidate"));
}

export function sessionCookieChanged() {
  invalidateSession();
  // Reuse the listener's channel so this tab cannot receive its own logout.
  channel?.postMessage("changed");
}

export function watchSession(onInvalidated: () => void) {
  if (typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel("fo-session-change");
  if (channel) channel.onmessage = event => {
    if (event.data === "changed") invalidateSession();
  };
  changes.addEventListener("invalidate", onInvalidated);
  return () => {
    channel?.close();
    channel = undefined;
    changes.removeEventListener("invalidate", onInvalidated);
  };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const started = generation;
  const res = await fetch(BASE + path, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (started !== generation) throw new Error("Session changed");
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/login" && path !== "/auth/register") {
      invalidateSession();
    }
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json();
  if (started !== generation) throw new Error("Session changed");
  return body;
}

export const api = {
  get: <T>(p: string) => request<T>(p),
  post: <T>(p: string, body?: unknown) =>
    request<T>(p, { method: "POST", body: body ? JSON.stringify(body) : undefined }),
  // For multipart uploads (documents): pass a FormData and skip JSON headers.
  upload: <T>(p: string, form: FormData) =>
    request<T>(p, { method: "POST", body: form, headers: {} }),
};
