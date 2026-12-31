import { useEffect, useRef, useState } from "react";
import type { DocCategory, Role } from "@fo/shared";
import { api, sessionVersion } from "../lib/api";
import { useAuth } from "../lib/auth";

interface Doc {
  id: string;
  title: string;
  category: string;
  createdAt: string;
  updatedAt: string;
  readerIds?: string[];
  uploadedById?: string | null;
}
interface Reader { id: string; email: string; role: Role; status: string }

const DOC_CATEGORIES: DocCategory[] = [
  "LEGAL", "TAX", "INSURANCE", "ESTATE",
  "STATEMENT", "CONTRACT", "IDENTITY", "OTHER",
];

export default function Documents() {
  const { user, sessionChecks } = useAuth();
  const manager = user?.role === "OWNER" || user?.role === "ADMIN";
  const [docs, setDocs] = useState<Doc[]>([]);
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Doc | null>(null);
  const [readers, setReaders] = useState<Reader[]>([]);
  const listVersion = useRef(0);
  const pendingDownload = useRef<AbortController | null>(null);
  const uploader = readers.find(u => u.id === editing?.uploadedById && u.role === "ADVISOR");
  const choices = readers.filter(u => {
    if (u.role !== "ADVISOR" && u.role !== "MEMBER") return false;
    if (editing?.readerIds?.includes(u.id)) return u.status === "ACTIVE" || u.status === "SUSPENDED";
    return u.status === "ACTIVE" && u.id !== uploader?.id;
  });
  const unlisted = editing?.readerIds?.filter(id => !choices.some(u => u.id === id)) ?? [];

  const load = async () => {
    const version = ++listVersion.current;
    try {
      const current = await api.get<Doc[]>("/documents");
      if (version !== listVersion.current) return;
      setDocs(current);
      setListError("");
    } catch (err) {
      if (version !== listVersion.current) return;
      setDocs([]);
      setListError((err as Error).message);
    }
  };
  useEffect(() => { void load(); }, [sessionChecks]);
  useEffect(() => () => pendingDownload.current?.abort(), []);

  const download = async (doc: Doc) => {
    const version = sessionVersion();
    const controller = new AbortController();
    pendingDownload.current = controller;
    setError("");
    setBusy(true);
    try {
      await api.download(`/documents/${doc.id}/download`, controller.signal);
    } catch (err) {
      if (controller.signal.aborted || version !== sessionVersion()) return;
      setError((err as Error).message);
      await load();
    } finally {
      pendingDownload.current = null;
      setBusy(false);
    }
  };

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
      setReaders(users);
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
      {listError && <p role="alert">{listError} <button onClick={load}>Retry list</button></p>}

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
        <form key={editing.id + editing.updatedAt} className="card" onSubmit={share} style={{ marginBottom: 24 }}>
          <h3>Access to {editing.title}</h3>
          <p>Active owners and admins can read this document. Select additional readers below.</p>
          {uploader && <p>Uploading advisor <strong>{uploader.email}</strong> can read this document
            while active, independently of any additional grant.</p>}
          {choices.map(u => (
            <label key={u.id} style={{ display: "block" }}>
              <input type="checkbox" name="reader" value={u.id} defaultChecked={editing.readerIds?.includes(u.id)} />
              {u.email} ({u.role}){u.id === uploader?.id && " · Additional grant only"}
              {u.status === "SUSPENDED" && " · Suspended. Keep checked to restore access on reactivation."}
            </label>
          ))}
          {!choices.length && <p>No eligible readers.</p>}
          {unlisted.length > 0 && <label style={{ display: "block" }}>
            <input type="checkbox" required /> Remove {unlisted.length} grants for accounts no longer eligible.
          </label>}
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
                <td><button disabled={busy} onClick={() => download(d)}
                  style={{ background: "none", padding: 0, color: "var(--accent)" }}>{d.title}</button></td>
                <td>{d.category}</td>
                <td>{new Date(d.createdAt).toLocaleDateString()}</td>
                {manager && <td><button disabled={busy} onClick={() => edit(d)}>Manage access</button></td>}
              </tr>
            ))}
            {!listError && docs.length === 0 && <tr><td colSpan={manager ? 4 : 3} style={{ color: "var(--muted)" }}>No documents yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
