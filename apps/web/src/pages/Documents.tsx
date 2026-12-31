import { useEffect, useState } from "react";
import type { DocCategory, Role } from "@fo/shared";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";

interface Doc {
  id: string;
  title: string;
  category: string;
  createdAt: string;
  updatedAt: string;
  readerIds?: string[];
}
interface Reader { id: string; email: string; role: Role; status: string }

const DOC_CATEGORIES: DocCategory[] = [
  "LEGAL", "TAX", "INSURANCE", "ESTATE",
  "STATEMENT", "CONTRACT", "IDENTITY", "OTHER",
];

export default function Documents() {
  const { user } = useAuth();
  const manager = user?.role === "OWNER" || user?.role === "ADMIN";
  const [docs, setDocs] = useState<Doc[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Doc | null>(null);
  const [choices, setChoices] = useState<Reader[]>([]);

  const load = () => api.get<Doc[]>("/documents").then(setDocs)
    .catch((err) => setError(err.message));
  useEffect(() => { load(); }, []);

  const upload = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    setError("");
    setBusy(true);
    try {
      await api.upload("/documents", new FormData(form));
      form.reset();
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const edit = async (doc: Doc) => {
    setError("");
    setBusy(true);
    try {
      const users = await api.get<Reader[]>("/auth/users");
      setChoices(users.filter(u => ["ADVISOR", "MEMBER"].includes(u.role) && u.status === "ACTIVE"));
      setEditing(doc);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const share = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editing) return;
    setError("");
    setBusy(true);
    try {
      const readerIds = new FormData(e.currentTarget).getAll("reader");
      await api.post(`/documents/${editing.id}/readers`, { updatedAt: editing.updatedAt, readerIds });
      setEditing(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
      setEditing(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1>Document Vault</h1>
      {error && <p role="alert" style={{ color: "var(--neg)" }}>{error}</p>}

      {(manager || user?.role === "ADVISOR") && (
        <div className="card" style={{ marginBottom: 24 }}>
          <h3>Upload Document</h3>
          <form onSubmit={upload} className="grid" style={{ alignItems: "end" }}>
            <label>Title * <input name="title" maxLength={180} required /></label>
            <label>Category <select name="category" defaultValue="OTHER">
              {DOC_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select></label>
            <label>PDF, PNG or JPEG, up to 20 MiB
              <input style={{ width: "100%" }} type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required />
            </label>
            <button disabled={busy} type="submit">Upload</button>
          </form>
        </div>
      )}

      {manager && editing && (
        <form key={editing.id} className="card" onSubmit={share} style={{ marginBottom: 24 }}>
          <h3>Access to {editing.title}</h3>
          <p>Owners, admins and the uploading advisor always have access. Select additional readers below.</p>
          {choices.map(u => (
            <label key={u.id} style={{ display: "block" }}>
              <input type="checkbox" name="reader" value={u.id} defaultChecked={editing.readerIds?.includes(u.id)} />
              {u.email} ({u.role})
            </label>
          ))}
          {!choices.length && <p>No eligible readers.</p>}
          <button type="submit" disabled={busy}>Save access</button>{" "}
          <button type="button" onClick={() => setEditing(null)} disabled={busy}>Cancel</button>
        </form>
      )}

      <div className="card">
        <table>
          <thead><tr><th>Title</th><th>Category</th><th>Added</th>{manager && <th>Access</th>}</tr></thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id}>
                <td><a href={`/api/documents/${d.id}/download`}>{d.title}</a></td>
                <td>{d.category}</td>
                <td>{new Date(d.createdAt).toLocaleDateString()}</td>
                {manager && <td><button disabled={busy} onClick={() => edit(d)}>Manage access</button></td>}
              </tr>
            ))}
            {docs.length === 0 && <tr><td colSpan={manager ? 4 : 3} style={{ color: "var(--muted)" }}>No documents yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
