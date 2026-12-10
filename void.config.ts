import { defineConfig } from "void/config";

export default defineConfig({
  routing: {
    typedRoutes: true,
    redirects: { "/journal": "/history" },
  },
  worker: {
    compatibility_date: "2026-03-24",
  },
  cloudflare: {
    // いまの Worker の公開の設定(deploy でこれを保つ)。変えるときはここを直す。
    workers_dev: true,
    preview_urls: true,
    // routes はなし(書かないと前の版の routes を保とうとして deploy が止まる)。
    routes: [],
  },
  head: {
    title: "暁光",
    htmlAttrs: { lang: "ja" },
    meta: [
      { charset: "utf8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      // 本人だけの画面なので、検索に載せない。
      { name: "robots", content: "noindex, nofollow" },
    ],
    link: [{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }],
  },
});
