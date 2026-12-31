import { useEffect, useRef, useState } from "react";
import { formatAmount, type AssetClass } from "@fo/shared";
import { api } from "../lib/api";

interface Account { id: string; name: string; type: string; }

interface Holding {
  id: string; quantity: string;
  instrument: { id: string; name: string; symbol: string | null; assetClass: string; currency: string };
  account: { name: string };
  latestPrice: { id: string; date: string; close: string } | null;
}

interface Snapshot {
  holdings: Holding[];
  allocation: { currency: string; byClass: Record<string, string> } | null;
  allocationError: string | null;
}

const ASSET_CLASSES: AssetClass[] = [
  "EQUITY", "FIXED_INCOME", "FUND", "CASH",
  "CRYPTO", "REAL_ESTATE", "PRIVATE", "COMMODITY", "OTHER",
];

export default function Portfolio() {
  const [data, setData] = useState<(Snapshot & { accounts: Account[] }) | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<"Price" | "Holding" | null>(null);
  const [error, setError] = useState("");
  const version = useRef(0);
  const [draft, setDraft] = useState<{ row: Holding; close: string } | null>(null);
  const disabled = !data || saving || !!draft;

  const [accountId, setAccountId] = useState("");
  const [instrumentName, setInstrumentName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [assetClass, setAssetClass] = useState<AssetClass>("EQUITY");
  const [quantity, setQuantity] = useState("");

  const load = async () => {
    const current = ++version.current;
    setData(null);
    setReadFailed(false);
    try {
      const [snapshot, accounts] = await Promise.all([
        api.get<Snapshot>("/portfolio/snapshot"),
        api.get<Account[]>("/accounts"),
      ]);
      if (current === version.current) setData({ ...snapshot, accounts });
    } catch {
      if (current === version.current) setReadFailed(true);
    }
  };
  useEffect(() => { load(); }, []);

  const addHolding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    setSaving(true);
    setSaved(null);
    setError("");
    try {
      await api.post("/portfolio/holdings", {
        accountId,
        instrumentName,
        symbol: symbol || undefined,
        assetClass,
        quantity,
      });
      setAccountId("");
      setInstrumentName("");
      setSymbol("");
      setAssetClass("EQUITY");
      setQuantity("");
      setSaved("Holding");
      await load();
    } catch (err) {
      setError((err as Error).message + " If unsure whether this was saved, reload to check before retrying.");
    } finally {
      setSaving(false);
    }
  };

  const savePrice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || saving) return;
    const { instrument, latestPrice } = draft.row;
    setSaving(true);
    setError("");
    try {
      await api.post(`/portfolio/instruments/${encodeURIComponent(instrument.id)}/prices`, {
        close: draft.close, currency: instrument.currency, expectedLatestId: latestPrice?.id ?? null,
      });
      setDraft(null);
      setSaved("Price");
      await load();
    } catch (err) {
      setError((err as Error).message + " Cancel and refresh to check the latest price before retrying.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h1>Portfolio</h1>
        {data && <button type="button" disabled={disabled}
          onClick={() => { setError(""); setSaved(null); void load(); }}>Refresh</button>}
      </div>
      {error && <p role="alert" style={{ color: "var(--neg)" }}>{error}</p>}
      {readFailed && <p role="alert">
        {saved ? `${saved} saved. Could not refresh the portfolio.` : "Could not load the portfolio."}{" "}
        <button type="button" onClick={() => load()}>Retry</button>
      </p>}
      {!data && !readFailed && <p role="status">{saved ? `${saved} saved. Refreshing…` : "Loading portfolio…"}</p>}
      {data && saved && <p role="status">{saved} saved.</p>}

      {data && data.holdings.length > 0 && <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 18 }}>Allocation by asset class</h2>
        {data.allocationError && <p role="status">{data.allocationError}</p>}
        {data.allocation && <div className="grid">
          {Object.entries(data.allocation.byClass).map(([key, value]) => (
            <div className="card" key={key}>
              <div className="label">{key.replaceAll("_", " ")}</div>
              <div className="stat" style={{ overflowWrap: "anywhere" }}>{formatAmount(value, data.allocation!.currency)}</div>
            </div>
          ))}
        </div>}
      </section>}

      {draft && data && <div className="card" style={{ marginBottom: 16, overflowWrap: "anywhere" }}>
        <h3>Record price for {draft.row.instrument.name} · {draft.row.account.name}</h3>
        <p>{draft.row.instrument.assetClass} · {draft.row.instrument.symbol ?? "No symbol"} · Latest unit price{" "}
          {draft.row.latestPrice ? formatAmount(draft.row.latestPrice.close, draft.row.instrument.currency) : "Missing"}</p>
        <p>This price applies to all holdings of this instrument in the household
          {" "}({data.holdings.filter(h => h.instrument.id === draft.row.instrument.id).length} in this report).
          It is recorded at the current server time and leaves account valuations unchanged.</p>
        <form onSubmit={savePrice} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end" }}>
          <label>Unit price ({draft.row.instrument.currency})
            <input autoFocus required disabled={saving} type="text" inputMode="decimal"
              pattern="-?[0-9]{1,20}([.][0-9]{1,8})?" title="Use up to 20 integer digits and 8 decimal places"
              style={{ display: "block", width: "100%" }} value={draft.close}
              onChange={e => setDraft({ ...draft, close: e.target.value })} />
          </label>
          <button type="submit" disabled={saving}>Save price</button>
          <button type="button" disabled={saving} onClick={() => { setDraft(null); setError(""); }}>Cancel</button>
        </form>
      </div>}

      <div className="card" style={{ overflowX: "auto" }}>
        <table>
          <thead><tr><th>Instrument</th><th>Class</th><th>Account</th><th>Quantity</th><th>Latest unit price</th><th></th></tr></thead>
          <tbody>
            {data?.holdings.map((h) => (
              <tr key={h.id}>
                <td style={{ overflowWrap: "anywhere" }}>{h.instrument.name}{h.instrument.symbol ? ` (${h.instrument.symbol})` : ""}</td>
                <td>{h.instrument.assetClass}</td>
                <td style={{ overflowWrap: "anywhere" }}>{h.account.name}</td>
                <td style={{ overflowWrap: "anywhere" }}>{h.quantity}</td>
                <td style={{ overflowWrap: "anywhere" }}>{h.latestPrice ? <>
                  {formatAmount(h.latestPrice.close, h.instrument.currency)}
                  <time dateTime={h.latestPrice.date} style={{ display: "block", fontSize: 13, color: "var(--muted)" }}>
                    {h.latestPrice.date.replace("T", " ").replace(/(?:\.000)?Z$/, " UTC")}
                  </time>
                </> : "Missing"}</td>
                <td><button type="button" disabled={disabled} aria-pressed={draft?.row.id === h.id}
                  onClick={() => { setSaved(null); setError(""); setDraft({ row: h, close: "" }); }}>Record price</button></td>
              </tr>
            ))}
            {data?.holdings.length === 0 && <tr><td colSpan={6} style={{ color: "var(--muted)" }}>No holdings yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="card" style={{ marginTop: 24 }}>
        <h3>Add Holding</h3>
        <form onSubmit={addHolding} className="holding-form" style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit,minmax(145px,1fr))", alignItems: "end" }}>
          <label>Account <select disabled={disabled} value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
            <option value="">—</option>
            {data?.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.type})</option>)}
          </select></label>
          <label>Instrument Name <input disabled={disabled} value={instrumentName} onChange={(e) => setInstrumentName(e.target.value)} required /></label>
          <label>Symbol <input disabled={disabled} value={symbol} onChange={(e) => setSymbol(e.target.value)} /></label>
          <label>Class <select disabled={disabled} value={assetClass} onChange={(e) => setAssetClass(e.target.value as AssetClass)}>
            {ASSET_CLASSES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
          <label>Quantity <input disabled={disabled} type="text" inputMode="decimal" pattern="[0-9]{1,20}([.][0-9]{1,8})?" title="Enter a positive quantity with up to 8 decimal places" value={quantity} onChange={(e) => setQuantity(e.target.value)} required /></label>
          <button type="submit" disabled={disabled}>{saving && !draft ? "Saving…" : "Add"}</button>
        </form>
      </div>
    </>
  );
}
