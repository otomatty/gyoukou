import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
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
    <section className="mx-auto my-10 max-w-[420px] rounded-lg bg-kumo-base p-4 ring ring-kumo-line">
      <h1 className="text-xl font-semibold">最初の登録</h1>
      <p className="mt-1.5 mb-4 text-sm text-kumo-subtle">
        登録できるのは、設定した持ち主のメールアドレス(OWNER_EMAIL)だけです。設定した合言葉(SETUP_CODE)も入力します。
      </p>
      <form
        className="grid grid-cols-1 gap-3"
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
        <Input
          className="w-full min-w-0"
          label="メールアドレス"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          className="w-full min-w-0"
          label="パスワード(8文字以上)"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Input
          className="w-full min-w-0"
          label="合言葉"
          type="password"
          autoComplete="off"
          required
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        {error && (
          <p className="text-sm text-kumo-danger" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          登録する
        </Button>
      </form>
      <p className="mt-4 text-sm text-kumo-subtle">
        登録が済んでいるなら{" "}
        <Link href="/login" className="text-kumo-link underline underline-offset-2">
          サインイン
        </Link>{" "}
        へ。
      </p>
    </section>
  );
}
