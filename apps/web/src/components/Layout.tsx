import { useState } from "react";
import { canVisit } from "../lib/access";
import { Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";

const links = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/accounts", label: "Accounts" },
  { to: "/portfolio", label: "Portfolio" },
  { to: "/documents", label: "Documents" },
  { to: "/members", label: "Members" },
  { to: "/sessions", label: "Sessions" },
];

export default function Layout() {
  const { user, logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const [failed, setFailed] = useState(false);
  const signOut = async () => {
    setSigningOut(true);
    try {
      await logout();
    } catch {
      setFailed(true);
      setSigningOut(false);
    }
  };
  const { pathname } = useLocation();
  if (!user || !canVisit(pathname, user.role)) return <Navigate to="/" replace />;
  if (signingOut || failed) {
    return <div className="login">
      {signingOut ? <p role="status">Signing out…</p> : <>
        <p role="alert">Sign out failed. Your session may still be active. Retry before leaving this device.</p>
        <button onClick={signOut}>Retry sign out</button>
      </>}
    </div>;
  }
  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">Family Office</div>
        <nav className="nav">
          {links.filter(l => canVisit(l.to, user.role)).map((l) => (
            <NavLink key={l.to} to={l.to} end={l.end}>{l.label}</NavLink>
          ))}
        </nav>
        <div style={{ marginTop: 32, color: "var(--muted)", fontSize: 13 }}>
          {user?.email}<br />
          <button onClick={signOut} style={{ background: "none", padding: 0, color: "var(--accent)" }}>Sign out</button>
        </div>
      </aside>
      <main className="main"><Outlet /></main>
    </div>
  );
}
