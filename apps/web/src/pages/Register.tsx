import { useEffect, useState } from "react";
import { useNavigate, Navigate } from "react-router-dom";
import { useAuth } from "../lib/auth";

export default function Register() {
  const { user, register, loading } = useAuth();
  const navigate = useNavigate();
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [otp, setOtp] = useState("");
  const [setup, setSetup] = useState<{ secret: string; enrollment: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  if (user) return <Navigate to="/" replace />;
  if (!token) return (
    <div className="login">
      <h2>Invitation required</h2>
      <p>Open the original invitation link or ask your family office for a new one.</p>
      <a href="/login">Sign in</a>
    </div>
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const result = await register(email, password, token, otp || undefined, setup?.enrollment);
      if (result) setSetup(result);
      else navigate("/", { replace: true });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="login" onSubmit={submit}>
      <h2>Accept invitation</h2>
      <input placeholder="Invited email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} readOnly={!!setup} required />
      <input type="password" autoComplete="new-password" placeholder="Password" value={password}
        onChange={(e) => setPassword(e.target.value)} minLength={12} readOnly={!!setup} required />
      <small>At least 12 characters and no more than 72 UTF-8 bytes.</small>
      {setup && <>
        <p>Add this key to your authenticator app. Choose time-based codes (6 digits, 30 seconds).</p>
        <code style={{ overflowWrap: "anywhere" }}>{setup.secret}</code>
        <input placeholder="Authenticator code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
          autoComplete="one-time-code" value={otp} onChange={(e) => setOtp(e.target.value)} required />
      </>}
      {error && <div role="alert" style={{ color: "var(--neg)" }}>{error}</div>}
      <button type="submit" disabled={loading || busy}>{setup ? "Verify and sign up" : "Accept and sign up"}</button>
      <a href="/login">Sign in</a>
    </form>
  );
}
