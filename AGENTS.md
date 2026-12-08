<!--injected-by-void-v1.13.1-->

## Void

- This project uses [Void](https://void.cloud), a full-stack Vite framework for Cloudflare Workers with file-based API routing, server-rendered pages, and typed backend services.
- Use Void's CLI and typed APIs. Before working with Void, read the relevant Markdown docs in `node_modules/void/docs/`; start with `guide/quickstart.md` for setup and `reference/cli.md` for commands.

<!--/injected-by-void-->

## このプロジェクトについて

- 米国株の自動売買。`src/core/` が売買と検証の本体で、Cloudflare に依存しない。`src/server/` が Cloudflare 上の段取り。
- コメント・文書・画面の文言は日本語で書く。
- 確かめ方: `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`。
- 戦略・バックテスト・指標を変えたら、`tests/parity.test.ts`(Python 版との一致)が通ることを確かめる。
  一致を崩す変更は、既定値では元の動きのままになるオプションとして足す。
- 合否の基準(`src/core/gate.ts`)は、結果を見てから緩めない。変えるときは版を上げ、`docs/requirements.md` に理由を書く。
- 鍵や合言葉を、コード・テスト・ログ・文書に書かない。
- 実際の証券会社へ発注するコードを変えたら、モック(`src/core/alpaca/mock.ts`)を使うテストを足す。
