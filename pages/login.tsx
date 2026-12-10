import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { Link } from "@void/react";
import { useState } from "react";
import { auth } from "void/client";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="mx-auto my-10 max-w-[420px] rounded-lg bg-kumo-base p-4 ring ring-kumo-line">
      <h1 className="text-xl font-semibold">サインイン</h1>
      <p className="mt-1.5 mb-4 text-sm text-kumo-subtle">
        この画面は本人だけが使います。
      </p>
      <form
        className="grid grid-cols-1 gap-3"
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
          label="パスワード"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && (
          <p className="text-sm text-kumo-danger" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          サインインする
        </Button>
      </form>
      <p className="mt-4 text-sm text-kumo-subtle">
        はじめて使うときは{" "}
        <Link href="/setup" className="text-kumo-link underline underline-offset-2">
          最初の登録
        </Link>{" "}
        をしてください。
      </p>
    </section>
  );
}
