import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Role, SessionUser } from "@fo/shared";
import { api, invalidateSession, sessionCookieChanged, sessionVersion, watchSession } from "./api";

interface InviteResult {
  id: string;
  token: string;
  role: Role;
  email: string;
  expiresAt: string;
}

interface Enrollment {
  secret: string;
  enrollment: string;
}

interface AuthState {
  user: SessionUser | null;
  loading: boolean;
  sessionChecks: number;
  foregroundChecks: number;
  login: (email: string, password: string, otp?: string) => Promise<void>;
  logout: () => Promise<void>;
  register: (email: string, password: string, token: string, otp?: string, enrollment?: string) => Promise<Enrollment | null>;
  createInvite: (opts: { email: string; role: Role; otp?: string }) => Promise<InviteResult>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionChecks, setSessionChecks] = useState(0);
  const [foregroundChecks, setForegroundChecks] = useState(0);

  useEffect(() => {
    let active = true;
    const initial = sessionVersion();
    const unsubscribe = watchSession(() => {
      setUser(null);
      setLoading(false);
    });
    api.get<SessionUser>("/auth/me")
      .then(result => {
        if (active && initial === sessionVersion()) setUser(result);
      })
      .catch(() => { /* Start signed out when the session cannot be verified. */ })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;
    let checking = false;
    let foregroundPending = false;
    const version = sessionVersion();
    // Reconcile idle tabs and pages restored from the browser's back/forward cache.
    const check = async (event?: Event) => {
      if (document.hidden || version !== sessionVersion()) return;
      if (event) foregroundPending = true;
      if (checking) return;
      checking = true;
      try {
        const current = await api.get<SessionUser>("/auth/me");
        if (!active || version !== sessionVersion()) return;
        if (current.id !== user.id || current.householdId !== user.householdId ||
            current.role !== user.role || current.email !== user.email) {
          invalidateSession();
        } else {
          // Grants and pending invitations can change without a change of identity.
          setSessionChecks(count => count + 1);
          // A foreground return can coincide with an in-flight interval check.
          // Avoid fetching the entire financial history on every timer tick.
          if (foregroundPending) {
            foregroundPending = false;
            setForegroundChecks(count => count + 1);
          }
        }
      } catch {
        // The API wrapper handles 401. Do not treat a transient outage as a logout.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
    };
  }, [user]);

  const login: AuthState["login"] = async (email, password, otp) => {
    const result = await api.post<SessionUser>("/auth/login", { email, password, otp });
    sessionCookieChanged();
    setUser(result);
  };

  const logout = async () => {
    await api.post("/auth/logout");
    sessionCookieChanged();
  };

  const register: AuthState["register"] = async (email, password, token, otp, enrollment) => {
    const result = await api.post<SessionUser | Enrollment>("/auth/register", {
      email, password, token, otp, enrollment,
    });
    if ("enrollment" in result) return result;
    sessionCookieChanged();
    setUser(result);
    return null;
  };

  const createInvite: AuthState["createInvite"] = opts => api.post<InviteResult>("/auth/invite", opts);

  return (
    <AuthContext.Provider value={{ user, loading, sessionChecks, foregroundChecks, login, logout, register, createInvite }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
