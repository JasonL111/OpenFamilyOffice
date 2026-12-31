import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";

interface SessionSummary {
  expiresAt: string;
  otherSessions: number;
}

export default function Sessions() {
  const { user, sessionChecks } = useAuth();
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [retry, setRetry] = useState(0);
  const [readError, setReadError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<number | "unknown" | null>(null);

  useEffect(() => {
    if (saving) return;
    let active = true;
    setConfirming(false);
    setSummary(null);
    setReadError("");
    api.get<SessionSummary>("/auth/sessions")
      .then(value => { if (active) setSummary(value); })
      .catch(() => { if (active) setReadError("Could not load sessions. Refresh to try again."); });
    return () => { active = false; };
  }, [sessionChecks, retry, saving]);

  const revokeOthers = async () => {
    if (!confirming || !summary?.otherSessions || saving) return;
    setSaving(true);
    try {
      const { revoked } = await api.post<{ revoked: number }>("/auth/sessions/revoke-others");
      setResult(revoked);
    } catch {
      setResult("unknown");
    } finally {
      setSummary(null);
      setConfirming(false);
      setSaving(false);
    }
  };

  return (
    <section style={{ maxWidth: 820 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
        <h1>Sessions</h1>
        <button type="button" disabled={saving || (!summary && !readError)}
          onClick={() => { setResult(null); setRetry(value => value + 1); }}>Refresh</button>
      </div>
      {readError && <p role="alert">{readError}</p>}
      {!summary && !readError && <p role="status">Checking sessions…</p>}
      {result === "unknown" && <p role="alert">Could not confirm sign-out. Check the latest count before trying again.</p>}
      {typeof result === "number" && <p role="status">
        {result ? `Signed out ${result} other ${result === 1 ? "session" : "sessions"}.` : "No other sessions were active."}
      </p>}
      {summary && <>
        <div className="card" style={{ overflowWrap: "anywhere" }}>
          <div className="label">Current session</div>
          <h2 style={{ fontSize: 20 }}>{user?.email}</h2>
          Expires <time dateTime={summary.expiresAt}>{new Date(summary.expiresAt).toLocaleString(undefined, {
            dateStyle: "medium", timeStyle: "long",
          })}</time>
        </div>
        <div className="card" style={{ marginTop: 16 }}>
          <div className="label">Other active sessions</div>
          <div className="stat" data-testid="other-sessions">{summary.otherSessions}</div>
          <p>Each separate sign-in counts as a session. Tabs sharing this session stay signed in.</p>
          {confirming ? <>
            <p>End all other active sessions for your account? Anyone using them will need to sign in again.</p>
            <button type="button" disabled={saving} onClick={() => setConfirming(false)}>Cancel</button>{" "}
            <button type="button" disabled={saving} onClick={revokeOthers} style={{ background: "var(--neg)" }}>
              {saving ? "Signing out…" : "Confirm sign out"}
            </button>
          </> : <button type="button" disabled={!summary.otherSessions}
            style={{ opacity: summary.otherSessions ? 1 : 0.55 }}
            onClick={() => { setResult(null); setConfirming(true); }}>Sign out other sessions</button>}
        </div>
      </>}
    </section>
  );
}
