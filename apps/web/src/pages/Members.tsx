import { useEffect, useRef, useState } from "react";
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

const pending = (invite: Invite) => !invite.usedAt && Date.parse(invite.expiresAt) > Date.now();

export default function Members() {
  const { user, createInvite, sessionChecks } = useAuth();
  const canInvite = user?.role === "OWNER" || user?.role === "ADMIN";

  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState("");
  const [fullName, setFullName] = useState("");
  const [relation, setRelation] = useState("");
  const [email, setEmail] = useState("");
  const [adding, setAdding] = useState(false);
  const [memberAdded, setMemberAdded] = useState(false);

  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [peopleFailed, setPeopleFailed] = useState(false);
  const [changingAccess, setChangingAccess] = useState(false);
  const [accessNotice, setAccessNotice] = useState("");
  const [invites, setInvites] = useState<Invite[]>([]);
  const [otp, setOtp] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("MEMBER");
  const [inviteResult, setInviteResult] = useState<{ id: string; link: string; expiresAt: string } | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [listError, setListError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const inviteRequest = useRef(0);
  const peopleRequest = useRef(0);
  const current = invites.find(i => i.id === inviteResult?.id && pending(i));

  const refreshInvites = async () => {
    const request = ++inviteRequest.current;
    try {
      const rows = await api.get<Invite[]>("/auth/invites?pending=true");
      if (request !== inviteRequest.current) return null;
      const active = rows.filter(pending);
      setInvites(active);
      setListError("");
      // A new invitation to the same email has a different one-time link.
      setInviteResult(result => active.some(i => i.id === result?.id) ? result : null);
      return active;
    } catch {
      if (request !== inviteRequest.current) return null;
      setInvites([]);
      setListError("Could not verify pending invitations. Links are hidden until verified.");
    }
  };

  const loadPeople = async () => {
    const request = ++peopleRequest.current;
    try {
      const [people, users] = await Promise.all([
        api.get<Member[]>("/members"),
        api.get<Account[]>("/auth/users"),
      ]);
      if (request !== peopleRequest.current) return;
      setMembers(people);
      setAccounts(users);
      setPeopleFailed(false);
    } catch {
      if (request !== peopleRequest.current) return;
      setMembers([]);
      setAccounts(null);
      setPeopleFailed(true);
    }
  };
  useEffect(() => {
    if (!canInvite) return;
    void loadPeople();
    void refreshInvites();
    return () => { inviteRequest.current++; peopleRequest.current++; };
  }, [canInvite, sessionChecks]);

  useEffect(() => {
    const next = invites.reduce((time, i) => Math.min(time, Date.parse(i.expiresAt)),
      inviteResult ? Date.parse(inviteResult.expiresAt) : Infinity);
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => {
      setInvites(rows => rows.filter(pending));
      setInviteResult(result => result && Date.parse(result.expiresAt) > Date.now() ? result : null);
    }, Math.max(0, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [invites, inviteResult]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!canInvite) return <p>Only owners and administrators can manage access.</p>;

  const changeAccess = async (path: string, prompt: string, account?: Account, status?: "ACTIVE" | "SUSPENDED") => {
    if (changingAccess || !window.confirm(prompt)) return;
    setChangingAccess(true);
    setAccessNotice("");
    setError("");
    peopleRequest.current++;
    inviteRequest.current++;
    if (inviteResult && path === `/auth/invites/${inviteResult.id}/revoke`) setInviteResult(null);
    try {
      const expected = account && { email: account.email, role: account.role, status: account.status };
      await api.post(path, { expected, status });
      if (account) {
        const action = status === "ACTIVE" ? "Access restored" : status === "SUSPENDED" ? "Access suspended" : "Sessions revoked";
        setAccessNotice(`${action} for ${account.email}.`);
      }
    } catch (err) {
      setError((err as Error).message + (account ? " If the outcome is uncertain, check the account and audit log before retrying." : ""));
    } finally {
      // A newer focus refresh can supersede this read. Keep old controls
      // hidden until a post-action directory request has actually succeeded.
      if (account) setAccounts(null);
      // A different manager may already have revoked this invitation.
      await Promise.all([loadPeople(), refreshInvites()]);
      setChangingAccess(false);
    }
  };

  const addMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (adding || !accounts) return;
    setAdding(true);
    setMemberAdded(false);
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
      setMemberAdded(true);
      setAccounts(null);
      await Promise.all([loadPeople(), refreshInvites()]);
    } catch (err) {
      setError((err as Error).message + " Check the member list before retrying if the result is uncertain.");
      await loadPeople();
    } finally {
      setAdding(false);
    }
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (generating) return;
    setGenerating(true);
    inviteRequest.current++;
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
      setInviteResult({ id: res.id, link, expiresAt: res.expiresAt });
      setInviteEmail("");
      setOtp("");
    } catch (err: any) {
      setInviteError(err.message);
    } finally {
      await refreshInvites();
      setGenerating(false);
    }
  };

  const copyLink = async () => {
    if (!inviteResult || !current || copying) return;
    setInviteError("");
    setCopying(true);
    try {
      const active = await refreshInvites();
      if (active === null) {
        setInviteError("The invitation list changed. Check the recipient and try copying again.");
        return;
      }
      if (!active) return;
      if (!active.some(i => i.id === inviteResult.id && pending(i))) {
        setInviteError("This invitation is no longer pending.");
        return;
      }
      await navigator.clipboard.writeText(inviteResult.link);
      setCopied(true);
    } catch {
      setInviteError("Copy the link manually using your browser.");
    } finally {
      setCopying(false);
    }
  };

  return (
    <>
      <h1>Members & Access</h1>
      {error && <p role="alert" style={{ color: "var(--neg)" }}>{error}</p>}
      {memberAdded && <p role="status">Member added.</p>}
      {accessNotice && <p role="status">{accessNotice}</p>}
      {peopleFailed && <p role="alert">Could not verify members and login accounts.{" "}
        <button type="button" disabled={changingAccess} onClick={() => loadPeople()}>Retry accounts</button>
      </p>}
      {!accounts && !peopleFailed && <p role="status">Loading members and login accounts…</p>}

      {accounts && <div className="card">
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
      </div>}

      <div className="card" style={{ marginTop: 24 }}>
        <h3>Add Member</h3>
        <form onSubmit={addMember} onChange={() => setMemberAdded(false)}
          style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr 1fr auto", alignItems: "end" }}>
          <label>
            Full Name * <input disabled={adding} value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          </label>
          <label>
            Relation <input disabled={adding} value={relation} onChange={(e) => setRelation(e.target.value)} placeholder="e.g. spouse, child" />
          </label>
          <label>
            Email <input disabled={adding} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button type="submit" disabled={adding || !accounts}>Add</button>
        </form>
      </div>

      {accounts && <div className="card" style={{ marginTop: 24 }}>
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
                    <button disabled={changingAccess} onClick={() => changeAccess(
                      `/auth/users/${account.id}/status`,
                      account.status === "ACTIVE"
                        ? `Suspend access for ${account.email} (${account.role})? This signs them out and expires pending invitations they issued. Document grants are retained.`
                        : `Restore access for ${account.email} (${account.role})? They must sign in again. Retained document grants may become active again.`,
                      account,
                      account.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE",
                    )}>{account.status === "ACTIVE" ? "Suspend" : "Restore"}</button>
                    {account.status === "ACTIVE" && <button disabled={changingAccess} onClick={() => changeAccess(
                      `/auth/users/${account.id}/revoke-sessions`,
                      `Sign out ${account.email} (${account.role}) on all devices? They can sign in again.`,
                      account,
                    )}>Sign out everywhere</button>}
                  </div>
                )}
              </td>
            </tr>
          ))}
          </tbody>
        </table>
      </div>}

      {canInvite && (
        <div className="card" style={{ marginTop: 24 }}>
          <h3>Invite to Login</h3>
          <form onSubmit={handleInvite} style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr auto auto", alignItems: "end" }}>
            <label>
              Email <input type="email" disabled={generating} value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} required />
            </label>
            <label>
              Role{" "}
              <select disabled={generating} value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
                {user?.role === "OWNER" && <option value="ADMIN">ADMIN</option>}
                <option value="ADVISOR">ADVISOR</option>
                <option value="MEMBER">MEMBER</option>
                <option value="VIEWER">VIEWER</option>
              </select>
            </label>
            <button type="submit" disabled={generating || copying}>Generate Invite</button>
            {inviteRole === "ADMIN" && <label>Fresh owner authenticator code
              <input disabled={generating} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                value={otp} onChange={e => setOtp(e.target.value)} required />
            </label>}
          </form>
          {inviteError && <p role="alert" style={{ color: "var(--neg)", marginTop: 8 }}>{inviteError}</p>}
          {listError && <p role="alert">{listError} <button onClick={refreshInvites}>Retry</button></p>}
          {inviteResult && current && (
            <div style={{ marginTop: 12, display: "grid", gap: 8 }}>
              <p style={{ color: "var(--muted)", margin: 0 }}>{current.email} · {current.role}</p>
              <small>This link is shown once. Send it only to the verified recipient via a private channel.</small>
              <code style={{ wordBreak: "break-all" }}>
                {inviteResult.link}
              </code>
              <button onClick={copyLink} disabled={copying} style={{ width: "fit-content" }}>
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
                  <button disabled={changingAccess} onClick={() => changeAccess(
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
