import { useEffect, useRef, useState } from "react";
import type { AssetClass } from "@fo/shared";
import { api } from "../lib/api";

interface Account { id: string; name: string; type: string; }

interface Holding {
  id: string; quantity: string;
  instrument: { name: string; symbol?: string; assetClass: string };
  account: { name: string };
}

const ASSET_CLASSES: AssetClass[] = [
  "EQUITY", "FIXED_INCOME", "FUND", "CASH",
  "CRYPTO", "REAL_ESTATE", "PRIVATE", "COMMODITY", "OTHER",
];

export default function Portfolio() {
  const [data, setData] = useState<{ holdings: Holding[]; accounts: Account[] } | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const version = useRef(0);
  const disabled = !data || saving;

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
      const [holdings, accounts] = await Promise.all([
        api.get<Holding[]>("/portfolio/holdings"),
        api.get<Account[]>("/accounts"),
      ]);
      if (current === version.current) setData({ holdings, accounts });
    } catch {
      if (current === version.current) setReadFailed(true);
    }
  };
  useEffect(() => { load(); }, []);

  const addHolding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    setSaving(true);
    setSaved(false);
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
      setSaved(true);
      await load();
    } catch (err) {
      setError((err as Error).message + " If unsure whether this was saved, reload to check before retrying.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <h1>Portfolio</h1>
      {error && <p role="alert" style={{ color: "var(--neg)" }}>{error}</p>}
      {readFailed && <p role="alert">
        {saved ? "Holding saved. Could not refresh the portfolio." : "Could not load the portfolio."}{" "}
        <button type="button" onClick={() => load()}>Retry</button>
      </p>}
      {!data && !readFailed && <p role="status">{saved ? "Holding saved. Refreshing…" : "Loading portfolio…"}</p>}

      <div className="card">
        <table>
          <thead><tr><th>Instrument</th><th>Class</th><th>Account</th><th>Quantity</th></tr></thead>
          <tbody>
            {data?.holdings.map((h) => (
              <tr key={h.id}>
                <td>{h.instrument.name}{h.instrument.symbol ? ` (${h.instrument.symbol})` : ""}</td>
                <td>{h.instrument.assetClass}</td>
                <td>{h.account.name}</td>
                <td>{h.quantity}</td>
              </tr>
            ))}
            {data?.holdings.length === 0 && <tr><td colSpan={4} style={{ color: "var(--muted)" }}>No holdings yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="card" style={{ marginTop: 24 }}>
        <h3>Add Holding</h3>
        <form onSubmit={addHolding} style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr 1fr 1fr 1fr auto", alignItems: "end" }}>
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
          <button type="submit" disabled={disabled}>{saving ? "Saving…" : "Add"}</button>
        </form>
      </div>
    </>
  );
}
