import { canVisit } from "../lib/access";
import { Navigate, NavLink, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";

const links = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/accounts", label: "Accounts" },
  { to: "/portfolio", label: "Portfolio" },
  { to: "/documents", label: "Documents" },
  { to: "/members", label: "Members" },
];

export default function Layout() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  if (!user || !canVisit(pathname, user.role)) return <Navigate to="/" replace />;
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
          <a onClick={logout} style={{ cursor: "pointer" }}>Sign out</a>
        </div>
      </aside>
      <main className="main"><Outlet /></main>
    </div>
  );
}
