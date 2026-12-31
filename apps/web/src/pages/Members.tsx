import { useEffect, useState } from "react";
import type { Role } from "@fo/shared";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";

interface Member {
  id: string;
  fullName: string;
  relation?: string;
  email?: string;
}

interface Account {
  id: string;
  email: string;
  role: Role;
  status: "ACTIVE" | "SUSPENDED" | "INVITED";
}

interface Invite {
  id: string;
  createdById: string;
  email: string;
  role: Role;
  usedAt: string | null;
  expiresAt: string;
}

export default function Members() {
  const { user, createInvite } = useAuth();
  const canInvite = user?.role === "OWNER" || user?.role === "ADMIN";

  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState("");
  const [fullName, setFullName] = useState("");
  const [relation, setRelation] = useState("");
  const [email, setEmail] = useState("");

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [otp, setOtp] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("MEMBER");
  const [inviteResult, setInviteResult] = useState<{ link: string; role: Role } | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [copied, setCopied] = useState(false);

  const load = async () => {
    if (!canInvite) return;
    try {
      const [people, users, invitations] = await Promise.all([
        api.get<Member[]>("/members"),
        api.get<Account[]>("/auth/users"),
        api.get<Invite[]>("/auth/invites"),
      ]);
      setMembers(people);
      setAccounts(users);
      setInvites(invitations.filter(i => !i.usedAt && Date.parse(i.expiresAt) > Date.now()));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => {
    load();
  }, [canInvite]);

  if (!canInvite) return <p>Only owners and administrators can manage access.</p>;

  const changeAccess = async (path: string, prompt: string, status?: string) => {
    if (!window.confirm(prompt)) return;
    setError("");
    setInviteResult(null);
    try {
      await api.post(path, status ? { status } : {});
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const addMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      await api.post("/members", {
        fullName,
        relation: relation || undefined,
        email: email || undefined,
      });
      setFullName("");
      setRelation("");
      setEmail("");
      load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError("");
    setInviteResult(null);
    setCopied(false);
    try {
      const res = await createInvite({
        email: inviteEmail,
        otp: inviteRole === "ADMIN" ? otp : undefined,
        role: inviteRole,
      });
      const link = `${window.location.origin}/register#token=${res.token}`;
      setInviteResult({ link, role: res.role });
      setInviteEmail("");
      setOtp("");
      await load();
    } catch (err: any) {
      setInviteError(err.message);
    }
  };

  const copyLink = () => {
    if (!inviteResult) return;
    if (!navigator.clipboard) {
      setInviteError("Copy the link manually using your browser.");
      return;
    }
    navigator.clipboard.writeText(inviteResult.link).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => setInviteError("Copy the link manually using your browser."));
  };

  return (
    <>
      <h1>Members & Access</h1>
      {error && <p style={{ color: "var(--neg)" }}>{error}</p>}

      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Relation</th>
              <th>Email</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id}>
                <td>{m.fullName}</td>
                <td>{m.relation ?? "—"}</td>
                <td>{m.email ?? "—"}</td>
              </tr>
            ))}
            {members.length === 0 && (
              <tr>
                <td colSpan={3} style={{ color: "var(--muted)" }}>
                  No members yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card" style={{ marginTop: 24 }}>
        <h3>Add Member</h3>
        <form onSubmit={addMember} style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr 1fr auto", alignItems: "end" }}>
          <label>
            Full Name * <input value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          </label>
          <label>
            Relation <input value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="e.g. spouse, child" />
          </label>
          <label>
            Email <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button type="submit">Add</button>
        </form>
      </div>

      <div className="card" style={{ marginTop: 24 }}>
        <h3>Login accounts</h3>
        <table>
          <thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Access</th></tr></thead>
          <tbody>
          {accounts.map(account => (
            <tr key={account.id}>
              <td>{account.email}</td><td>{account.role}</td><td>{account.status}</td>
              <td>
                {user?.role === "OWNER" && account.role !== "OWNER" && account.status !== "INVITED" && (
                  <div style={{ display: "flex", gap: 8 }}>
                    <button onClick={() => changeAccess(
                      `/auth/users/${account.id}/status`,
                      `${account.status === "ACTIVE" ? "Suspend" : "Restore"} access for ${account.email}?`,
                      account.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE",
                    )}>{account.status === "ACTIVE" ? "Suspend" : "Restore"}</button>
                    {account.status === "ACTIVE" && <button onClick={() => changeAccess(
                      `/auth/users/${account.id}/revoke-sessions`,
                      `Sign out ${account.email} on all devices?`,
                    )}>Sign out everywhere</button>}
                  </div>
                )}
              </td>
            </tr>
          ))}
          </tbody>
        </table>
      </div>

      {canInvite && (
        <div className="card" style={{ marginTop: 24 }}>
          <h3>Invite to Login</h3>
          <form onSubmit={handleInvite} style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr auto auto", alignItems: "end" }}>
            <label>
              Email <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} required />
            </label>
            <label>
              Role{" "}
              <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
                {user?.role === "OWNER" && <option value="ADMIN">ADMIN</option>}
                <option value="ADVISOR">ADVISOR</option>
                <option value="MEMBER">MEMBER</option>
                <option value="VIEWER">VIEWER</option>
              </select>
            </label>
            <button type="submit">Generate Invite</button>
            {inviteRole === "ADMIN" && <label>Fresh owner authenticator code
              <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                value={otp} onChange={e => setOtp(e.target.value)} required />
            </label>}
          </form>
          {inviteError && <p style={{ color: "var(--neg)", marginTop: 8 }}>{inviteError}</p>}
          {inviteResult && (
            <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
              <p style={{ color: "var(--muted)", margin: 0 }}>Role: {inviteResult.role}</p>
              <small>This link is shown once. Send it only to the verified recipient via a private channel.</small>
              <code style={{ wordBreak: "break-all" }}>
                {inviteResult.link}
              </code>
              <button onClick={copyLink} style={{ width: "fit-content" }}>
                {copied ? "Copied!" : "Copy Link"}
              </button>
            </div>
          )}
          {invites.length > 0 && (
            <>
              <h3>Pending invitations</h3>
              {invites.map(i => <p key={i.id}>
                {i.email} · {i.role} · Expires {new Date(i.expiresAt).toLocaleString()}{" "}
                {(user?.role === "OWNER" || i.createdById === user?.id) &&
                  <button onClick={() => changeAccess(
                    `/auth/invites/${i.id}/revoke`, `Revoke the invitation for ${i.email}?`,
                  )}>Revoke</button>}
              </p>)}
            </>
          )}
        </div>
      )}
    </>
  );
}
