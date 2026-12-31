import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Role, SessionUser } from "@fo/shared";
import { api } from "./api";

interface InviteResult {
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
  login: (email: string, password: string, otp?: string) => Promise<void>;
  logout: () => Promise<void>;
  register: (email: string, password: string, token: string, otp?: string, enrollment?: string) => Promise<Enrollment | null>;
  createInvite: (opts: { email: string; role: Role; otp?: string }) => Promise<InviteResult>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api.get<SessionUser>("/auth/me")
      .then(result => { if (active) setUser(result); })
      .catch(() => { if (active) setUser(null); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const login: AuthState["login"] = async (email, password, otp) => {
    setUser(await api.post<SessionUser>("/auth/login", { email, password, otp }));
  };

  const logout = async () => {
    await api.post("/auth/logout");
    setUser(null);
  };

  const register: AuthState["register"] = async (email, password, token, otp, enrollment) => {
    const result = await api.post<SessionUser | Enrollment>("/auth/register", {
      email, password, token, otp, enrollment,
    });
    if ("enrollment" in result) return result;
    setUser(result);
    return null;
  };

  const createInvite: AuthState["createInvite"] = opts => api.post<InviteResult>("/auth/invite", opts);

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, register, createInvite }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
