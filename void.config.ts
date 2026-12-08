import { defineConfig } from "void/config";

export default defineConfig({
  routing: {
    typedRoutes: true,
  },
  worker: {
    compatibility_date: "2026-03-24",
  },
  head: {
    title: "us-daytrade",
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
