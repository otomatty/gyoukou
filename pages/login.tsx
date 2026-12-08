import { Link } from "@void/react";
import { useState } from "react";
import { auth } from "void/client";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel" style={{ maxWidth: 420, margin: "40px auto" }}>
      <h1>サインイン</h1>
      <p className="note" style={{ margin: "6px 0 16px" }}>
        この画面は本人だけが使います。
      </p>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void (async () => {
            setBusy(true);
            setError("");
            const result = await auth.signIn.email({ email, password });
            setBusy(false);
            if (result.error) {
              setError("メールアドレスかパスワードが違います。");
            } else {
              window.location.href = "/";
            }
          })();
        }}
      >
        <label>
          メールアドレス
          <input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label>
          パスワード
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary" disabled={busy}>
          サインインする
        </button>
      </form>
      <p className="note" style={{ marginTop: 16 }}>
        はじめて使うときは <Link href="/setup">最初の登録</Link> をしてください。
      </p>
    </section>
  );
}
