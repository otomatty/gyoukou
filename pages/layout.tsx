import { Badge } from "@cloudflare/kumo/components/badge";
import { Button } from "@cloudflare/kumo/components/button";
import { Link, useShared } from "@void/react";
import { auth } from "void/client";
import type { ReactNode } from "react";
import "./kumo.css";

const MENU = [
  { href: "/", label: "ホーム" },
  { href: "/history", label: "ふり返り" },
  { href: "/validation", label: "検証" },
] as const;

const MODE_LABELS = { demo: "デモ(架空の値動き)", paper: "ペーパー口座", live: "実弾" };

export default function Layout({ children }: { children: ReactNode }) {
  const { auth: session, mode } = useShared();
  const user = session?.user;
  return (
    // Kumo の文書に従い、アプリのルート要素に isolation: isolate を付ける。
    <div className="shell isolate">
      <header className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3.5 text-kumo-default">
        <div className="text-[16px] font-bold">暁光</div>
        {user && (
          <>
            <nav
              className="flex min-h-9 flex-wrap items-center gap-0.5 rounded-lg bg-kumo-recessed p-0.5"
              aria-label="画面の切り替え"
            >
              {MENU.map(({ href, label }) => (
                <Link
                  key={href}
                  href={href}
                  className="inline-flex h-8 items-center rounded-md px-2.5 text-sm font-medium whitespace-nowrap text-kumo-subtle no-underline hover:text-kumo-default aria-[current=page]:bg-kumo-base aria-[current=page]:text-kumo-default aria-[current=page]:shadow-sm aria-[current=page]:ring aria-[current=page]:ring-kumo-line"
                >
                  {label}
                </Link>
              ))}
            </nav>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <Badge variant={mode === "live" ? "error" : "secondary"}>{MODE_LABELS[mode]}</Badge>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  void auth.signOut().then(() => {
                    window.location.href = "/login";
                  });
                }}
              >
                サインアウト
              </Button>
            </div>
          </>
        )}
      </header>
      <main>{children}</main>
    </div>
  );
}
