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

async function request<T>(path: string, init?: RequestInit, read = (res: Response): Promise<T> => res.json()): Promise<T> {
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
  const body = await read(res);
  if (started !== generation) throw new Error("Session changed");
  return body;
}

async function download(path: string, signal: AbortSignal) {
  const file = await request(path, { signal }, async res => {
    // The vault sends fixed attachment names. Never save an HTML error page
    // or turn a user-provided title into a local file name.
    const name = /^attachment;\s*filename="(document\.(?:pdf|png|jpg|bin))"$/i
      .exec(res.headers.get("Content-Disposition") ?? "")?.[1];
    if (!name || res.headers.get("Content-Type")?.split(";")[0] !== "application/octet-stream") {
      throw new Error("Unexpected download response");
    }
    return { name, blob: await res.blob() };
  });
  if (signal.aborted) return;
  if (!file) throw new Error("Missing download response");
  const link = document.createElement("a");
  link.download = file.name;
  link.href = URL.createObjectURL(file.blob);
  try {
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

export const api = {
  download,
  get: <T>(p: string) => request<T>(p),
  post: <T>(p: string, body?: unknown) =>
    request<T>(p, { method: "POST", body: body ? JSON.stringify(body) : undefined }),
  // For multipart uploads (documents): pass a FormData and skip JSON headers.
  upload: <T>(p: string, form: FormData) =>
    request<T>(p, { method: "POST", body: form, headers: {} }),
};
