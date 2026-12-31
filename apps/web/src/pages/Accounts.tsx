import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { formatAmount, type AccountType } from "@fo/shared";
import { api } from "../lib/api";

interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  institution?: string;
  valuations: { date: string; value: string; currency: string }[];
}

const ACCOUNT_TYPES: AccountType[] = [
  "CASH", "BANK", "BROKERAGE", "RETIREMENT", "CRYPTO",
  "REAL_ESTATE", "PRIVATE_EQUITY", "LOAN", "OTHER",
];

function ValuationTime({ date }: { date: string }) {
  return <time dateTime={date} style={{ display: "block", color: "var(--muted)", fontSize: 13 }}>
    {date.replace("T", " ").replace(/(?:\.000)?Z$/, " UTC")}
  </time>;
}

interface HistoryPage {
  valuations: Account["valuations"];
  nextBefore: string | null;
}

function ValuationHistory({ account, onClose }: { account: Account; onClose: () => void }) {
  const [boundaries, setBoundaries] = useState<string[]>([]);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [failed, setFailed] = useState(false);
  const navigate = (next: string[]) => {
    setPage(null);
    setFailed(false);
    setBoundaries(next);
  };
  useEffect(() => {
    let active = true;
    const before = boundaries.at(-1);
    const query = before ? "?before=" + encodeURIComponent(before) : "";
    api.get<HistoryPage>(`/accounts/${encodeURIComponent(account.id)}/valuations${query}`)
      .then(result => { if (active) setPage(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [account.id, boundaries]);

  return (
    <section className="card" style={{ marginTop: 16 }} aria-label="Valuation history">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <h2 style={{ margin: "0 auto 0 0", fontSize: 18, overflowWrap: "anywhere" }}>
          Valuation history for {account.name}
        </h2>
        <button type="button" disabled={!page && !failed} onClick={() => navigate([])}>Refresh history</button>
        <button type="button" onClick={onClose}>Close history</button>
      </div>
      {failed && <p role="alert">Could not load valuation history.{" "}
        <button type="button" onClick={() => navigate([...boundaries])}>Retry history</button>
      </p>}
      {!failed && !page && <p role="status">Loading valuation history…</p>}
      {page && <>
        <p>Each time shows its last saved value. Refresh to return to the newest records.</p>
        {page.valuations.length === 0 ? <p>No valuations recorded.</p> : (
          <div style={{ maxHeight: "42vh", overflow: "auto" }} tabIndex={0}>
            <table>
              <thead><tr><th>Time (UTC)</th><th>Recorded value</th></tr></thead>
              <tbody>
                {page.valuations.map(row => <tr key={row.date}>
                  <td><ValuationTime date={row.date} /></td>
                  <td style={{ overflowWrap: "anywhere" }}>{formatAmount(row.value, row.currency)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        )}
        {(boundaries.length > 0 || page.nextBefore) && <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 12 }}>
          {boundaries.length > 0 && <button type="button" onClick={() => navigate(boundaries.slice(0, -1))}>Newer</button>}
          <span role="status">Page {boundaries.length + 1}</span>
          {page.nextBefore && <button type="button" onClick={() => navigate([...boundaries, page.nextBefore!])}>Older</button>}
        </div>}
      </>}
    </section>
  );
}

export default function Accounts() {
  const [params] = useSearchParams();
  const missingOnly = params.get("valuation") === "missing";
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [listError, setListError] = useState("");
  const missing = accounts?.filter(account => !account.valuations.length) ?? [];
  const visible = missingOnly ? missing : (accounts ?? []);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("BANK");
  const [members, setMembers] = useState<{ id: string; fullName: string }[]>([]);
  const [ownerMemberId, setOwnerMemberId] = useState("");

  const [draft, setDraft] = useState<{ accountId: string; date: string; amount: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const selected = visible.find(a => a.id === draft?.accountId);
  const latest = selected?.valuations[0];
  const [historyId, setHistoryId] = useState<string | null>(null);
  const history = visible.find(a => a.id === historyId);
  useEffect(() => { setHistoryId(null); }, [missingOnly]);
  const listVersion = useRef(0);

  const load = async (saved = false) => {
    const version = ++listVersion.current;
    setAccounts(null);
    setListError("");
    try {
      const rows = await api.get<Account[]>("/accounts");
      if (version === listVersion.current) setAccounts(rows);
    } catch (err) {
      if (version === listVersion.current) {
        setListError(saved ? "Saved, but the account list could not refresh." :
          (err as Error).message || "Could not load accounts.");
      }
    }
  };
  useEffect(() => {
    load();
    api.get<typeof members>("/members").then(setMembers).catch(err => setError(err.message));
  }, []);

  const createAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !accounts) return;
    setSaving(true);
    setError("");
    try {
      await api.post("/accounts", { name, type, ownerMemberId: ownerMemberId || undefined });
      setOwnerMemberId("");
      setName("");
      await load(true);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const editValuation = (accountId: string) => {
    if (saving || draft?.accountId === accountId) return;
    setError("");
    if (historyId !== accountId) setHistoryId(null);
    setDraft({ accountId, date: "", amount: "" });
  };

  const submitValuation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !draft || !selected) return;
    setSaving(true);
    setError("");
    try {
      await api.post(`/accounts/${draft.accountId}/valuations`, {
        date: draft.date,
        value: draft.amount,
      });
      setDraft(null);
      await load(true);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <h1>Accounts</h1>
      {error && <p role="alert" style={{ color: "var(--neg)" }}>{error}</p>}
      {saving && <p role="status">Saving…</p>}

      <div className="card" style={{ marginBottom: 24 }}>
        <h3>New Account</h3>
        <form onSubmit={createAccount} style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr 1fr auto", alignItems: "end" }}>
          <label>Name <input disabled={saving} value={name} onChange={(e) => setName(e.target.value)} required /></label>
          <label>Type <select disabled={saving} value={type} onChange={(e) => setType(e.target.value as AccountType)}>
            {ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select></label>
          <label>Owner <select disabled={saving} value={ownerMemberId} onChange={e => setOwnerMemberId(e.target.value)}>
            <option value="">Household</option>
            {members.map(m => <option key={m.id} value={m.id}>{m.fullName}</option>)}
          </select></label>
          <button type="submit" disabled={saving || !accounts}>Add</button>
        </form>
      </div>

      {listError && <p role="alert">
        {listError} <button type="button" onClick={() => load()}>Retry account list</button>
      </p>}
      {!accounts && !listError && <p role="status">Loading accounts…</p>}
      {accounts && <div className="card">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{missingOnly ? "Missing valuations" : "All accounts"}</h2>
          {accounts.length > 0 && <span role="status">
            {accounts.length - missing.length} of {accounts.length} {accounts.length === 1 ? "account" : "accounts"} valued
          </span>}
          {missingOnly ? <Link to="/accounts">Show all accounts</Link> :
            missing.length > 0 && <Link to="/accounts?valuation=missing">Show missing valuations</Link>}
        </div>
        <table>
          <thead>
            <tr><th>Name</th><th>Type</th><th>Currency</th><th>Latest Value</th><th></th></tr>
          </thead>
          <tbody>
            {visible.map((a) => (
              <tr key={a.id}>
                <td style={{ overflowWrap: "anywhere" }}>{a.name}</td>
                <td>{a.type}</td>
                <td>{a.currency}</td>
                <td style={{ overflowWrap: "anywhere" }}>{a.valuations[0] ? <>
                  {formatAmount(a.valuations[0].value, a.valuations[0].currency)}
                  <ValuationTime date={a.valuations[0].date} />
                </> : "—"}</td>
                <td><div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <button disabled={saving} aria-pressed={selected?.id === a.id}
                    onClick={() => editValuation(a.id)}>Record Valuation</button>
                  <button type="button" disabled={saving || (!!selected && selected.id !== a.id)}
                    aria-expanded={historyId === a.id} onClick={() => setHistoryId(historyId === a.id ? null : a.id)}>History</button>
                </div></td>
              </tr>
            ))}
            {visible.length === 0 && <tr><td colSpan={5} style={{ color: "var(--muted)" }}>
              {accounts.length === 0 ? "No accounts yet." : "All accounts have a valuation."}
            </td></tr>}
          </tbody>
        </table>
      </div>}

      {history && <ValuationHistory key={history.id} account={history} onClose={() => setHistoryId(null)} />}

      {draft && selected && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Record Valuation for {selected.name}</h3>
          <p>Dates are saved at 00:00 UTC. Saving again at the same time replaces that value.</p>
          {latest && draft.date && Date.parse(latest.date) > Date.parse(draft.date) &&
            <p role="status">A later valuation will remain the latest balance.</p>}
          <form onSubmit={submitValuation} style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr auto", alignItems: "end" }}>
            <label>Date <input type="date" disabled={saving} value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} required /></label>
            <label>Amount ({selected.currency}) <input type="text" inputMode="decimal" pattern="-?[0-9]{1,26}([.][0-9]{1,2})?" title="Enter up to 26 digits and up to 2 decimal places" disabled={saving} value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} required /></label>
            <button type="submit" disabled={saving}>Save</button>
          </form>
          <button disabled={saving} style={{ marginTop: 8, background: "transparent", color: "var(--muted)", border: "1px solid var(--border)" }}
            onClick={() => { setDraft(null); setError(""); }}>Cancel</button>
        </div>
      )}
    </>
  );
}
