import { useEffect, useRef, useState } from "react";
import type { DocCategory, Role } from "@fo/shared";
import { api, sessionVersion } from "../lib/api";
import { useAuth } from "../lib/auth";
import AccessReview from "../components/AccessReview";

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
type Editor = Pick<Doc, "id" | "updatedAt"> & { readers: Reader[] };

const DOC_CATEGORIES: DocCategory[] = [
  "LEGAL", "TAX", "INSURANCE", "ESTATE",
  "STATEMENT", "CONTRACT", "IDENTITY", "OTHER",
];

export default function Documents() {
  const { user, sessionChecks } = useAuth();
  const manager = user?.role === "OWNER" || user?.role === "ADMIN";
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const clearFilters = () => { setQuery(""); setCategory(""); };
  const term = query.trim().normalize().toLowerCase();
  const matches = docs?.filter(d =>
    (!category || d.category === category) && (!term || d.title.normalize().toLowerCase().includes(term))
  ) ?? [];
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [listError, setListError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  // Recheck the target even if the reader directory arrived after a list refresh.
  const editing = editor && docs?.find(d => d.id === editor.id && d.updatedAt === editor.updatedAt);
  const readers = editor?.readers ?? [];
  useEffect(() => {
    if (editor && !editing) {
      setEditor(null);
      setError("Document changed or unavailable. Reopen access from the current list.");
    }
  }, [editor, editing]);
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
      setDocs(null);
      setListError((err as Error).message || "Could not load documents.");
    }
  };
  useEffect(() => { void load(); }, [sessionChecks]);
  useEffect(() => () => pendingDownload.current?.abort(), []);

  const download = async (doc: Doc) => {
    const version = sessionVersion();
    const controller = new AbortController();
    pendingDownload.current = controller;
    setError("");
    setNotice("");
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
    if (busy || editor || !docs) return;
    setReviewing(false);
    const form = e.currentTarget;
    const data = new FormData(form);
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await api.upload("/documents", data);
      form.reset();
      clearFilters();
      setNotice("Document uploaded.");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const edit = async (doc: Doc) => {
    if (busy || editor) return;
    setReviewing(false);
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const users = await api.get<Reader[]>("/auth/users");
      setEditor({ id: doc.id, updatedAt: doc.updatedAt, readers: users });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const share = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || !editing) return;
    const readerIds = new FormData(e.currentTarget).getAll("reader");
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await api.post(`/documents/${editing.id}/readers`, { updatedAt: editing.updatedAt, readerIds });
      setError("");
      setNotice("Access saved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEditor(null);
      await load();
      setBusy(false);
    }
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h1>Document Vault</h1>
        {manager && !reviewing && <button type="button" disabled={busy || !!editor || !docs}
          onClick={() => setReviewing(true)}>Review by user</button>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" style={{ color: "var(--neg)" }}>{error}</p>}
      {listError && <p role="alert">{listError} <button onClick={load}>Retry list</button></p>}
      {manager && reviewing && docs && <AccessReview onClose={() => setReviewing(false)} />}

      {(manager || user?.role === "ADVISOR") && (
        <div className="card" style={{ marginBottom: 24 }}>
          <h3>Upload Document</h3>
          <form onSubmit={upload} style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "end" }}>
            <label style={{ flex: "2 1 220px" }}>Title *
              <input name="title" maxLength={180} required disabled={busy} style={{ width: "100%" }} /></label>
            <label style={{ flex: "1 1 160px" }}>Category <select name="category" defaultValue="OTHER" disabled={busy} style={{ width: "100%" }}>
              {DOC_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select></label>
            <label style={{ flex: "2 1 280px", minWidth: 0 }}>PDF, PNG or JPEG, up to 20 MiB
              <input style={{ width: "100%" }} type="file" name="file" accept=".pdf,.png,.jpg,.jpeg" required disabled={busy} />
            </label>
            <button disabled={busy || !!editor || !docs} type="submit">Upload</button>
          </form>
        </div>
      )}

      {manager && editing && (
        <form key={editing.id + editing.updatedAt} className="card" onSubmit={share} style={{ marginBottom: 24 }}>
          <h3 style={{ overflowWrap: "anywhere" }}>Access to {editing.title}</h3>
          <p>Active owners and admins can read this document. Select additional readers below.</p>
          {uploader && <p>Uploading advisor <strong>{uploader.email}</strong> can read this document
            while active, independently of any additional grant.</p>}
          {choices.map(u => (
            <label key={u.id} style={{ display: "block" }}>
              <input type="checkbox" name="reader" value={u.id} disabled={busy} defaultChecked={editing.readerIds?.includes(u.id)} />
              {u.email} ({u.role}){u.id === uploader?.id && " · Additional grant only"}
              {u.status === "SUSPENDED" && " · Suspended. Keep checked to restore access on reactivation."}
            </label>
          ))}
          {!choices.length && <p>No eligible readers.</p>}
          {unlisted.length > 0 && <label style={{ display: "block" }}>
            <input type="checkbox" required disabled={busy} /> Remove {unlisted.length} grants for accounts no longer eligible.
          </label>}
          <button type="submit" disabled={busy}>Save access</button>{" "}
          <button type="button" onClick={() => setEditor(null)} disabled={busy}>Cancel</button>
        </form>
      )}

      {!docs && !listError && <p role="status">Loading documents…</p>}
      {docs && <div className="card">
        <div role="search" className="grid" style={{ alignItems: "end" }}>
          <label>Search titles
            <input type="search" value={query} onChange={e => setQuery(e.target.value)}
              autoComplete="off" spellCheck={false} disabled={busy || !!editor} style={{ width: "100%" }} />
          </label>
          <label>Filter by category
            <select value={category} onChange={e => setCategory(e.target.value)}
              disabled={busy || !!editor} style={{ width: "100%" }}>
              <option value="">All categories</option>
              {DOC_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <button type="button" style={{ background: "transparent", color: "var(--accent)", border: "1px solid var(--border)" }}
            disabled={busy || !!editor || (!query && !category)}
            onClick={clearFilters}>Clear filters</button>
        </div>
        <p role="status">{matches.length} of {docs.length} {docs.length === 1 ? "document" : "documents"}</p>
        <table>
          <thead><tr><th>Title</th><th>Category</th><th>Added</th>{manager && <th>Access</th>}</tr></thead>
          <tbody>
            {matches.map((d) => (
              <tr key={d.id}>
                <td><button disabled={busy} onClick={() => download(d)}
                  style={{ background: "none", padding: 0, color: "var(--accent)", overflowWrap: "anywhere", textAlign: "left" }}>{d.title}</button></td>
                <td>{d.category}</td>
                <td>{new Date(d.createdAt).toLocaleDateString()}</td>
                {manager && <td><button disabled={busy || !!editor} onClick={() => edit(d)}>Manage access</button></td>}
              </tr>
            ))}
            {matches.length === 0 && <tr><td colSpan={manager ? 4 : 3} style={{ color: "var(--muted)" }}>
              {docs.length ? "No matching documents." : "No documents yet."}
            </td></tr>}
          </tbody>
        </table>
      </div>}
    </>
  );
}
