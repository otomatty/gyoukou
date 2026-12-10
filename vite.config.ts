import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import tailwindcss from "@tailwindcss/vite";
import { voidReact } from "@void/react/plugin";
import { defineConfig } from "vite-plus";
import { voidPlugin } from "void";

export default defineConfig({
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: [
      ...cloudflare.ignorePatterns,
      "**/dist/**",
      "**/.void/**",
      "**/.wrangler/**",
      "**/.cloudflare/**",
      "tools/**",
    ],
    rules: {
      // 型付き配列の添字(noUncheckedIndexedAccess)で、数値計算の全体に `!` を使っている。
      "typescript/no-non-null-assertion": "off",
      // 次の規則は、まだ直していない(JSON を読む境界と、記録の fields の型)。直したら外す。
      "typescript/no-unsafe-type-assertion": "off",
      "quality/no-known-value-widening": "off",
      "quality/no-unsafe-dictionary-type": "off",
      "quality/no-chained-type-assertions": "off",
      "quality/no-unknown-returns": "off",
    },
    overrides: [
      {
        files: ["cli/**"],
        rules: { "no-console": "off", "unicorn/prefer-top-level-await": "off" },
      },
      {
        files: ["tests/**"],
        // テストでは日付を 20240102 のような整数で書く。桁区切りを入れると読みにくい。
        rules: {
          "unicorn/consistent-function-scoping": "off",
          "unicorn/numeric-separators-style": "off",
        },
      },
    ],
  },
  test: {
    include: ["tests/**/*.test.ts"],
  },
  plugins: [voidPlugin(), voidReact({ react: { compiler: true } }), tailwindcss()],
});
