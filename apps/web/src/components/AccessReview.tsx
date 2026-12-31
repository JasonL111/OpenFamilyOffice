import { useEffect, useState } from "react";
import type { Role } from "@fo/shared";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";

interface Reader { id: string; email: string; role: Role; status: string }
interface Review {
  reader: Reader;
  documents: {
    id: string; title: string; category: string; createdAt: string;
    allowed: boolean; viaRole: boolean; viaUpload: boolean; granted: boolean;
  }[];
}

function ReviewResults({ userId }: { userId: string }) {
  const [result, setResult] = useState<Review | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    api.get<Review>(`/documents/access-review/${encodeURIComponent(userId)}`)
      .then(data => { if (active) setResult(data); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [userId]);

  if (failed) return <p role="alert">Could not verify access. Refresh the review to try again.</p>;
  if (!result) return <p role="status">Checking access…</p>;
  const { reader, documents } = result;
  return <>
    <p role="status" style={{ overflowWrap: "anywhere" }}>
      <strong>{reader.email}</strong> · {reader.role} · {reader.status} · {documents.filter(d => d.allowed).length} allowed
    </p>
    <p>This review covers the entire vault. Sign-in requirements still apply.
      Blocked entries may become readable after an account or role change.</p>
    {!documents.length ? <p>No related documents.</p> : (
      <div style={{ maxHeight: "48vh", overflow: "auto" }} tabIndex={0}>
        <table>
          <thead><tr><th>Document</th><th>Access source</th><th>Policy</th></tr></thead>
          <tbody>
            {documents.map(d => <tr key={d.id}>
              <td style={{ overflowWrap: "anywhere" }}>{d.title}
                <div style={{ color: "var(--muted)", fontSize: 13 }}>
                  {d.category} · {d.createdAt.replace("T", " ").replace(/(?:\.000)?Z$/, " UTC")}
                </div>
              </td>
              <td>{[d.viaRole && "Manager role", d.viaUpload && "Advisor upload", d.granted && "Direct grant"]
                .filter(Boolean).join(" · ")}</td>
              <td>{d.allowed ? "Allowed" : "Blocked"}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
    )}
  </>;
}

export default function AccessReview({ onClose }: { onClose: () => void }) {
  const { sessionChecks } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [userId, setUserId] = useState("");
  const [users, setUsers] = useState<Reader[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setUsers(null);
    setFailed(false);
    api.get<Reader[]>("/auth/users").then(rows => {
      if (!active) return;
      setUsers(rows);
      setUserId(current => rows.some(u => u.id === current) ? current : "");
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [sessionChecks, refresh]);

  return (
    <section className="card" style={{ marginBottom: 24 }} aria-label="Access review">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "end" }}>
        <label style={{ flex: "1 1 220px", minWidth: 0 }}>Review user
          <select style={{ width: "100%" }} disabled={!users} value={userId} onChange={e => setUserId(e.target.value)}>
            <option value="">Select a user</option>
            {users?.map(u => <option key={u.id} value={u.id}>{u.email}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => setRefresh(value => value + 1)}>Refresh review</button>
        <button type="button" onClick={onClose}>Close review</button>
      </div>
      {failed && <p role="alert">Could not load users. Refresh the review to try again.</p>}
      {!users && !failed && <p role="status">Loading users…</p>}
      {users && userId && <ReviewResults key={userId} userId={userId} />}
    </section>
  );
}
