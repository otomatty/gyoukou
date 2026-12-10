import { defineMiddleware } from "void";
import { getUser, requireAuth } from "void/auth";
import { resolveMode } from "../src/server/config";
import type { TradingMode } from "../src/server/config";

declare module "void" {
  interface CloudContextVariables {
    shared: { auth: { user: { email: string } | null }; mode: TradingMode };
  }
}

/** サインインなしで開ける場所。それ以外はすべてサインインを求める。 */
const PUBLIC_PREFIXES = ["/login", "/setup", "/api/auth/", "/__void/", "/favicon.svg", "/assets/"];

export default defineMiddleware(async (c, next) => {
  const path = new URL(c.req.url).pathname;
  const isPublic = PUBLIC_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
  // 報告の受け口は、合言葉(REPORT_TOKEN)で守る。
  const isReportUpload = path === "/api/reports" && c.req.method === "POST";
  if (!isPublic && !isReportUpload) {
    if (path.startsWith("/api/")) {
      requireAuth(c);
    } else {
      requireAuth(c, { throwRedirect: "/login" });
    }
  }
  const user = getUser();
  c.set("shared", {
    auth: { user: user ? { email: user.email } : null },
    mode: resolveMode(c.env).mode,
  });
  await next();
});
