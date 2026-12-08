import { Link } from "@void/react";
import { useState } from "react";
import { auth } from "void/client";

export default function Setup() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel" style={{ maxWidth: 420, margin: "40px auto" }}>
      <h1>最初の登録</h1>
      <p className="note" style={{ margin: "6px 0 16px" }}>
        登録できるのは、設定した持ち主のメールアドレス(OWNER_EMAIL)だけです。設定した合言葉(SETUP_CODE)も入力します。
      </p>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void (async () => {
            setBusy(true);
            setError("");
            const result = await auth.signUp.email(
              { email, password, name: email.split("@")[0] ?? "owner" },
              { headers: { "x-setup-code": code } },
            );
            setBusy(false);
            if (result.error) {
              setError(
                "登録できませんでした。メールアドレスと合言葉を確かめてください。パスワードは8文字以上にします。",
              );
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
          パスワード(8文字以上)
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label>
          合言葉
          <input
            type="password"
            autoComplete="off"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary" disabled={busy}>
          登録する
        </button>
      </form>
      <p className="note" style={{ marginTop: 16 }}>
        登録が済んでいるなら <Link href="/login">サインイン</Link> へ。
      </p>
    </section>
  );
}
