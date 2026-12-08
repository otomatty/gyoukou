import { Link, useShared } from "@void/react";
import { auth } from "void/client";
import type { ReactNode } from "react";
import "./style.css";

export default function Layout({ children }: { children: ReactNode }) {
  const user = useShared().auth?.user;
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          us-daytrade<small>米国株の日中モメンタム</small>
        </div>
        {user && (
          <nav className="nav" aria-label="画面の切り替え">
            <Link href="/">運用</Link>
            <Link href="/history">成績と段階</Link>
            <Link href="/validation">検証</Link>
            <Link href="/journal">記録</Link>
          </nav>
        )}
        <span className="spacer" />
        {user && (
          <button
            type="button"
            className="linklike"
            onClick={() => {
              void auth.signOut().then(() => {
                window.location.href = "/login";
              });
            }}
          >
            サインアウト
          </button>
        )}
      </header>
      <main>{children}</main>
    </div>
  );
}
