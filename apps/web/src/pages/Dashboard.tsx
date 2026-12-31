import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { formatAmount, type NetWorthSnapshot, type NetWorthHistoryPoint } from "@fo/shared";
import { canVisit } from "../lib/access";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";

// Keep balances exact even when two very large amounts differ by one cent.
// Only the plotted pixel offsets need to be converted to JS numbers.
function Sparkline({ data }: { data: NetWorthHistoryPoint[] }) {
  const values = data.map(d => BigInt(d.netWorth.replace(".", "")));
  const min = values.reduce((a, b) => a < b ? a : b);
  const max = values.reduce((a, b) => a > b ? a : b);
  const steps = max - min >= 4n ? 4 : Number(max - min);
  const ticks = Array.from({ length: steps + 1 }, (_, i) => {
    const cents = min + (max - min) * BigInt(i) / BigInt(steps || 1);
    const digits = (cents < 0n ? -cents : cents).toString().padStart(3, "0");
    const label = (cents < 0n ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
    return { cents, label: formatAmount(label, data[0].currency) };
  });
  const left = Math.max(...ticks.map(t => t.label.length)) * 7 + 12;
  const x = (i: number) => left + i / (data.length - 1) * (592 - left);
  const y = (value: bigint) => max === min ? 96 : 176 - Number((value - min) * 1600n / (max - min)) / 10;
  const points = values.map((v, i) => `${x(i)},${y(v)}`).join(" ");

  return (
    <svg viewBox="0 0 600 210" style={{ width: "100%", maxHeight: 260 }}>
      {ticks.map(({ cents, label }) => (
        <g key={label}>
          <line x1={left} y1={y(cents)} x2={592} y2={y(cents)} stroke="var(--border)" />
          <text x={left - 8} y={y(cents)} textAnchor="end" dominantBaseline="middle" fill="var(--muted)" fontSize={11}>
            {label}
          </text>
        </g>
      ))}
      <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" />
      {data.map((d, i) => (
        <circle key={d.date} cx={x(i)} cy={y(values[i])} r={3}
          stroke="var(--accent)" fill={d.partial ? "var(--surface)" : "var(--accent)"}>
          <title>{d.date} · {formatAmount(d.netWorth, d.currency)}{d.partial && " (partial)"}</title>
        </circle>
      ))}
      <text x={left} y={202} fill="var(--muted)" fontSize={11}>{data[0].date}</text>
      <text x={592} y={202} textAnchor="end" fill="var(--muted)" fontSize={11}>
        {data[data.length - 1].date}
      </text>
    </svg>
  );
}

export default function Dashboard() {
  const { user, foregroundChecks } = useAuth();
  const [snapshot, setSnapshot] = useState<NetWorthSnapshot | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setSnapshot(null);
    setError("");
    api.get<NetWorthSnapshot>("/accounts/net-worth/snapshot")
      .then(result => { if (active) setSnapshot(result); })
      .catch(err => { if (active) setError(err.message || "Could not load net worth."); });
    return () => { active = false; };
  }, [foregroundChecks, retry]);

  const nw = snapshot?.summary;
  const history = snapshot?.history ?? [];

  return (
    <>
      <h1>Dashboard</h1>
      {error && <p role="alert" style={{ color: "var(--neg)" }}>
        {error} <button type="button" onClick={() => setRetry(n => n + 1)}>Retry</button>
      </p>}
      {!snapshot && !error && <p role="status">Loading net worth…</p>}
      {nw?.partial && <p>
        Totals exclude accounts without a valuation.{" "}
        {user && canVisit("/accounts", user.role) &&
          <Link to="/accounts?valuation=missing">Review missing valuations</Link>}
      </p>}
      <div className="grid" style={{ overflowWrap: "anywhere" }}>
        <div className="card">
          <div className="label">Net worth</div>
          <div className="stat">{nw ? formatAmount(nw.netWorth, nw.currency) : "—"}</div>
        </div>
        <div className="card">
          <div className="label">Assets</div>
          <div className="stat pos">{nw ? formatAmount(nw.assets, nw.currency) : "—"}</div>
        </div>
        <div className="card">
          <div className="label">Liabilities</div>
          <div className="stat neg">{nw ? formatAmount(nw.liabilities, nw.currency) : "—"}</div>
        </div>
      </div>
      {history.length > 1 && (
        <div className="card" style={{ marginTop: 24 }}>
          <div className="label" style={{ marginBottom: 12 }}>
            Net worth over time ({history[0].currency})
          </div>
          {history.some(point => point.partial) && (
            <p>Hollow points show partial totals. They exclude accounts with no valuation on or before that date.</p>
          )}
          <Sparkline data={history} />
        </div>
      )}
    </>
  );
}
