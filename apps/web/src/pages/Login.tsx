import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";

export default function Login() {
  const { login, loading } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(email, password, otp || undefined);
      navigate("/", { replace: true });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="login" onSubmit={submit}>
      <h2>Sign in</h2>
      <input placeholder="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input type="password" autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      <input placeholder="Authenticator code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
        autoComplete="one-time-code" value={otp} onChange={(e) => setOtp(e.target.value)} />
      <small>Owners and administrators must enter a fresh six-digit code.</small>
      {error && <div role="alert" style={{ color: "var(--neg)" }}>{error}</div>}
      <button disabled={loading || busy} type="submit">Sign in</button>
      <small>New here? Open the invitation link sent by your family office.</small>
    </form>
  );
}
