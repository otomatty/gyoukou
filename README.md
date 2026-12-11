# 暁光(gyoukou)

米国株(最初は SPY の1銘柄)のデイトレードを、**検証 → 仮想売買 → 少額の実弾**の順に進めるための自動売買システムです。
検証の厳しさは [daytrade-bot](https://github.com/otomatty/daytrade-bot) から、発注まわりの安全装置と運用の画面は
[kabu-daytrade-bot](https://github.com/otomatty/kabu-daytrade-bot) から引き継ぎ、TypeScript の1つのコードにまとめました。
[Void](https://void.cloud) のアプリとして Cloudflare Workers で動きます。

名前の由来: 米国市場は日本時間の夜から明け方(暁)に開きます。その時間に動き続けるシステムなので「暁光」としました。

> **ご注意**
> このソフトウェアは利益を保証しません。検証に合格した戦略でも、実際の売買では損失が出ることがあります。
> 実弾のモードは、仮想売買の段階に合格するまで動かないようにしてあります。投資の判断はご自身の責任で行ってください。

## いまの段階

| 段階             | 状態                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 過去データで検証 | Python 版で gate-v2 に合格済み([記録](docs/validation/2026-12-03-spy-intraday-momentum.md))。SPY の実データで追加の点検(robustness-v1)も 10/10 合格(robust)([記録](docs/validation/2026-12-09-spy-robustness-real-data.md))。同じ設定で QQQ も 10/10 合格([記録](docs/validation/2026-12-09-qqq-robustness-real-data.md)) |
| 仮想売買         | 仕組みは完成。Alpaca のペーパー口座の鍵を設定すると始まります。60営業日以上の実績が必要です                                                                                                                                                                                                                               |
| 少額の実弾       | 未解禁。仮想売買の段階に合格し、合言葉を設定するまで動きません                                                                                                                                                                                                                                                            |

## 全体の形

```mermaid
flowchart LR
    subgraph 手元や CI で動かす
        CLI[コマンド<br>pnpm cli ...]
    end
    subgraph Cloudflare
        CRON[定期実行<br>毎分] --> DO[Trader<br>Durable Object]
        DO --> D1[(D1<br>記録・成績・足)]
        PAGES[画面と API<br>Void Pages] --> DO
        PAGES --> D1
    end
    ALPACA[Alpaca<br>時価とペーパー口座]
    CLI -- 1分足の取得 --> ALPACA
    CLI -- 検証・研究の報告 --> PAGES
    DO -- 足の取得・発注・照合 --> ALPACA
    DO -- 通知 --> HOOK[Slack / Discord]
```

同じ売買ロジック(`src/core/`)を、次の4つの場面でそのまま使います。

| 場面       | 時価                | 約定                  | 動かし方                                   |
| ---------- | ------------------- | --------------------- | ------------------------------------------ |
| 検証・研究 | 保存した過去の1分足 | 計算                  | `pnpm cli validate` / `research` / `paper` |
| デモ       | 架空の値動き        | モックの証券会社      | `TRADING_MODE=demo`(鍵が無いときの既定)    |
| 仮想売買   | Alpaca の本物の時価 | Alpaca のペーパー口座 | `TRADING_MODE=paper`                       |
| 実弾       | Alpaca の本物の時価 | **本物の発注**        | `TRADING_MODE=live`(未解禁)                |

## はじめに(口座なしで動かす)

Node.js 24.22 以上と pnpm を使います。

```bash
pnpm install
pnpm test          # テスト
pnpm typecheck     # 型チェック
pnpm lint          # リント
```

手元で画面を動かすには、`.env` を作ってから開発サーバーを起動します。

```ini
# .env(Git には入れません)
TRADING_MODE=demo
OWNER_EMAIL=you@example.com
SETUP_CODE=好きな合言葉
REPORT_TOKEN=報告を送るときの合言葉
```

```bash
pnpm dev
```

`http://localhost:5173/setup` を開き、`OWNER_EMAIL` のメールアドレスと `SETUP_CODE` で最初の登録をします。
デモでは時刻が自動では進みません。ホームの「デモの時計」で、30分ずつ、または1日の終わりまで進めます。

## 検証と研究(コマンド)

新しい仮説を検証する前に、仮説と合格の条件を台帳に書きます([試した候補の台帳](docs/research-ledger.md))。運用のロジックは、見直しの区切りまで固定します([研究と見直しの進め方](docs/research-process.md))。

`validate`、`research`、`paper` は既定で、ニューヨークの日付で 2025-12-01 以降の足を外します。gate-v2 と robustness-v1 に合格した候補は、`pnpm cli validate --bars data/SPY_1min.csv.gz --final-check` で最後の確認を1回だけ行い、結果を台帳に記録します。候補を検証したときと同じ足のファイルを `--bars` に指定し、`--long-only` や `--no-vwap` など、戦略や初期資金のオプションも同じ指定にします。検証の開始日は `--final-check` で決まります。

鍵は環境変数 `ALPACA_API_KEY_ID` と `ALPACA_API_SECRET_KEY` に設定します。リポジトリやコマンドの引数には書きません。

```bash
pnpm cli check       # Alpaca につながるか確かめる
pnpm cli fetch --symbol SPY --start 2016-01-01 --end 2026-11-30 --out data/SPY_1min.csv.gz
pnpm cli validate --bars data/SPY_1min.csv.gz --oos-start 2021-01-01
pnpm cli research --bars data/SPY_1min.csv.gz --oos-start 2021-01-01 --out reports/research.json
pnpm cli paper    --bars data/SPY_1min.csv.gz --start 2021-01-04 --journal reports/paper.jsonl
```

| コマンド              | すること                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `fetch`               | 通常の取引時間の1分足を取得し、日ごとの欠けを直前の終値で補って保存する                          |
| `validate`            | 戦略を決める期間と検証期間に分けて再生し、gate-v2 で合否を出す                                   |
| `research`            | 下の「追加の点検」をすべて実行し、報告を JSON に保存する                                         |
| `paper`               | 1分足を1本ずつ再生する。リスクの制限ありの結果と、制限なしの再生とバックテストの突き合わせを出す |
| `nullcheck` / `power` | 架空のデータで、検証の道具そのものを点検する                                                     |
| `publish`             | 報告をアプリに送り、検証の画面に出す                                                             |

`research` と `paper` は、`--symbol` を省略すると足のファイル名の先頭(例: `QQQ_1min.csv.gz` の `QQQ`)から銘柄を決めます。
ファイル名から決められないときは `--symbol` で指定します。両方の銘柄が食い違うときは、警告を出して `--symbol` の指定を使います。

`validate` と `research` に `--strategy orb` を付けると、寄り付きのレンジブレイクを台帳 H-003 の基準設定で検証できます。省略時は日中モメンタム(`--strategy momentum`)です。寄り付きのレンジブレイクの最後の確認には `validate --strategy orb --final-check` を使います。

どちらの戦略も `--long-only`(または `--no-short`)で買いだけになります。日中モメンタムでは `--no-vwap` で VWAP の条件を外せます。

### 合否の基準(gate-v2)

検証期間について、コスト込みのシャープ 0.8 以上、t値 2.0 以上、最大下落 20% 以内、取引 200 回以上、
コストを2倍にしても累積収益率がプラス。**基準は変えていません。**

### 追加の点検(robustness-v1)

gate-v2 に合格した成績が、偶然や「結果を見てから選んだ設定」で出たものではないかを確かめます。
項目と基準は、実データの結果を見る前に決めました。

| 項目                                         | 見ていること                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| 戦略を決める期間のシャープがプラス           | 検証期間だけが良いのではないか                                           |
| DSR 0.95 以上                                | 試した設定の数(54通り)で割り引いても、シャープがプラスと言えるか         |
| シャープの90%区間の下限がプラス              | 日次の収益率を並べ直して作った、誤差の幅                                 |
| 日の入れ替え検定の p 値 0.05 以下            | 戦略の建玉の動きを別の日の値動きに当てても、同じくらい勝ててしまわないか |
| 半分の期間で選んだ設定が、残り半分でも勝てる | 良い設定を選ぶことに意味があるか                                         |
| ウォークフォワードのシャープ 0.5 以上        | 過去の窓で選んだ設定を次の窓に当て続けた成績                             |
| 周りの設定の 80% 以上でシャープがプラス      | 論文の設定の1点だけが良いのではないか                                    |
| 最も良い10日を除いても対数収益がプラス       | 利益が少数の日に偏りすぎていないか                                       |
| 60営業日で10%の下落に当たる確率              | リスクの目安(判定には使いません)                                         |

点検の結果の読み方と、架空のデータで道具そのものを点検した結果は
[docs/validation/2026-12-08-validation-tools.md](docs/validation/2026-12-08-validation-tools.md) にあります。

## 仮想売買を始める(Cloudflare に置く)

1. **Alpaca のペーパー口座の鍵を作る。** 実弾の口座の鍵は使いません。
2. **Cloudflare に置く。** 通常は自動デプロイです。初回と緊急時だけ、手元でデプロイします。

   **自動デプロイ(通常)。** main にマージすると、GitHub Actions(`.github/workflows/ci.yml`)が検査のあとにデプロイします。
   GitHub に次の2つを登録しておきます。値は README に書きません。

   | 種類                | 名前                           | 内容                                                                                                                                     |
   | ------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
   | Repository secret   | `CLOUDFLARE_API_TOKEN`         | 対象のアカウントだけに絞ったトークン。権限は Workers Scripts: Edit(Void の文書では Workers Editor)と D1: Edit(マイグレーションの適用) |
   | Repository variable | `CLOUDFLARE_WORKERS_SUBDOMAIN` | workers.dev のアカウントのサブドメイン。`my-team` か `my-team.workers.dev` の形。無いと、デプロイ後の確認で止まります                     |

   どちらかが空だと、デプロイの最初に `::error::` を出して失敗します。

   取引時間中(平日 UTC 12:50〜22:10)の push は、デプロイを見送ります。
   Cloudflare はコードの更新時に、使用中の Durable Object の要求を止めてエラーにします。
   売買中に止まると、Alpaca への発注は出ているのに帳簿に残らず、食い違うおそれがあります。
   順番待ちのあいだに取引時間に入ったら、デプロイの直前でやめます。
   見送った分は、平日 22:20 UTC の定期実行が、最新の main をデプロイします。デプロイ済みなら何もしません。
   緊急時は、Actions の「Run workflow」で `force` を付けて実行すると、取引時間中でもデプロイします。

   **手動でデプロイする(初回と緊急時)。**
   ```bash
   pnpm exec void connect --platform cloudflare
   pnpm exec void deploy --platform cloudflare
   ```
   `connect` で deploy 先を Cloudflare と保存します。保存しないと、`secret put` が Cloudflare ではなく Void の基盤に向かいます。
   はじめての実行で Cloudflare へのサインインを求められます。D1 と Durable Object は自動で用意され、
   `db/migrations/` のマイグレーションが適用されます。
   手動でも、取引時間中は避けます。deploy で `void.lock.json` が変わったら、コミットします。
3. **秘密の値を設定する。**
   ```bash
   pnpm exec void secret put ALPACA_API_KEY_ID
   pnpm exec void secret put ALPACA_API_SECRET_KEY
   pnpm exec void secret put OWNER_EMAIL
   pnpm exec void secret put SETUP_CODE
   pnpm exec void secret put REPORT_TOKEN
   pnpm exec void secret put NOTIFY_WEBHOOK_URL      # 任意。Slack か Discord の Webhook
   pnpm exec void secret put TRADING_MODE            # paper。最後に入れる
   ```
   値は聞かれたときに入力します(伏せ字になります)。コマンドの引数には書きません。
   `SETUP_CODE` と `REPORT_TOKEN` はヘッダーで送られるので、半角の英数字だけにします。
   `TRADING_MODE` は、Alpaca の鍵を入れたあとに最後に `paper` にします。鍵が片方でも無いと、paper にしても失敗はせず demo(架空の値動きとモックの証券会社)で動き、Alpaca の仮想売買は行われません。入れ終わったら、画面でモードが paper になっていることを確かめます。
4. **最初の登録をする。** `https://<アプリ>/setup` で、`OWNER_EMAIL` と `SETUP_CODE` を入力します。
   入力するのは、`OWNER_EMAIL` と `SETUP_CODE` に入れたのと同じ値です。合わないと「登録できませんでした」になります。
5. **検証の報告を送る(任意)。**
   ```bash
   REPORT_TOKEN=... pnpm cli publish --report reports/research.json --url https://<アプリ>
   ```

定期実行は、米国市場の時間帯(UTC 13:00〜21:59、月〜金)に毎分動きます。日本時間では夜から早朝です。

主な設定(すべて環境変数。既定値は `env.ts`):

| 名前                      | 既定     | 意味                                                                                   |
| ------------------------- | -------- | -------------------------------------------------------------------------------------- |
| `SYMBOL`                  | `SPY`    | 売買する銘柄                                                                           |
| `CAPITAL_USD`             | `100000` | 帳簿の最初の資金                                                                       |
| `MAIN_ALLOW_SHORT`        | `false`  | 主の帳簿で売りをするか。既定は買いだけ(日本の個人口座では空売りできない会社が多いため) |
| `RISK_DAILY_LOSS_PCT`     | `0.01`   | 1日の損失の上限                                                                        |
| `RISK_MAX_DRAWDOWN_PCT`   | `0.1`    | 最高値からの下落の上限                                                                 |
| `RISK_MAX_ORDERS_PER_DAY` | `20`     | 1日の注文数の上限                                                                      |
| `ALPACA_LIVE_FEED`        | `iex`    | 実時間の足の配信元。SIP の実時間は Alpaca の有料プランが必要                           |

## 画面

- **ホーム**では、状態の帯、緊急停止、今日の損益、損失の上限までの残り、次の段階までの進み具合を確認できます。値動きと建玉の図、今日の出来事、新規停止や全決済などの操作もここにあります。
- **ふり返り**では、次の段階へ進む条件、資金の推移、日ごとの成績を確認できます。日を選ぶと発注・約定・停止・異常の記録が表示され、取引は CSV で書き出せます。
- **検証**では、報告の結論、合否の条件、検証期間の資金の推移、追加の点検を確認できます。年ごとの成績、利益の偏り、コストの感度などは「くわしい内訳」にあります。

はじめて使うときは「最初の登録」を開き、登録後は「サインイン」から入ります。

## 安全装置

| 仕組み           | 内容                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 戦略は発注しない | 戦略は目標の向きを出すだけ。株数と発注の可否はエンジンとリスク管理が決める                                               |
| 持ち越さない     | 引けの2分前に成行で決済する。引けのあとに建玉が残っていたら「決済の漏れ」として止め、通知する                            |
| 1日の損失の上限  | 含み損益を含む資金が当日の開始時点から 1% 下がると、決済してその日の新規を止める                                         |
| 最大下落         | 資金の最高値から 10% 下がると、決済して解除するまで止める                                                                |
| 注文数の上限     | 1日 20 件に達したら、決済の注文だけを出す。注文は同時に1つまで                                                           |
| 緊急停止         | 画面から。すぐ決済し、解除するまで注文を出さない。建玉が残っているうちは解除できない                                     |
| 二重発注の防止   | 注文番号をこちらで決めて送るので、同じ注文は二重に受け付けられない。応答が途切れた発注は再送せず、次の足で受付を確かめる |
| 証券会社との照合 | 毎分、帳簿と証券会社の建玉を突き合わせる。2回続けて合わなければ、証券会社を正として決済して止める                        |
| データの欠け     | 3分までの欠けは直前の終値で補う。それより長い欠けは、決済してその日は建てない                                            |
| 途中からの起動   | 取引時間の途中で動き出した日は、古い足で発注せず、その日は建てない                                                       |
| カレンダーの照合 | 証券会社のカレンダーと内蔵の規則が食い違う日は、売買しない                                                               |
| 発注エラーの連続 | 3回続いたら止める                                                                                                        |
| 検証との差の監視 | 引けのあと、確定した足(SIP)で同じ日を再生し、判断と損益を実際と突き合わせる                                              |
| 実弾の解禁       | 仮想売買の段階(60営業日以上、事故 0 件、スリッページが想定の 1.5 倍以内など)に合格するまで動かない                       |

## 構成

画面の部品には Kumo (`@cloudflare/kumo`) と Tailwind CSS v4 を使います。

```
src/core/            売買と検証の本体(Workers でも Node.js でも動く。Cloudflare に依存しない)
  strategy/            戦略(日中モメンタム)
  engine.ts            売買エンジン(検証の再生・仮想売買・実弾で共通)
  risk.ts              リスクの制御
  broker/              証券会社のつなぎ口(sim.ts=計算、alpaca.ts=Alpaca)
  alpaca/              Alpaca の API、足の取得、モック
  backtest.ts metrics.ts gate.ts validation.ts   検証
  research/            追加の点検(ブートストラップ、入れ替え検定、ウォークフォワード など)
  stage-gate.ts        仮想売買の段階の合否
src/server/          Cloudflare 上の段取り(runtime.ts)、保存先、設定、デモの値動き
src/ui/              画面の部品(図、表示の整形)
durable-objects/     Trader(売買を受け持つ Durable Object)
crons/               毎分の定期実行
pages/ routes/       画面と API
db/                  D1 のスキーマとマイグレーション
cli/                 コマンド
tests/               テスト(fixtures は Python 版から書き出した突き合わせ用のデータ)
docs/                要件定義、設計、検証の記録
```

## Python 版との関係

戦略・バックテスト・指標・合否の判定は、Python 版と同じ計算順で移植しました。
`tests/fixtures/` には Python 版の出力(足ごとの目標建玉、日次の損益、取引、指標)があり、
`tests/parity.test.ts` が一致を確かめます。作り直すには:

```bash
uv run --project <daytrade-bot のパス> python tools/golden/make_fixtures.py tests/fixtures
```

## 分かっている制約

- 実時間の足は、無料プランでは IEX の配信です。検証に使った SIP(全取引所)とは足が少し違い、判断が食い違うことがあります。
  食い違いは毎日の突き合わせで数えます。
- バックテストは引けの終値で決済する前提ですが、実際は引けの2分前に成行で決済します。この差も毎日の突き合わせに出ます。
- Alpaca は1つの注文で建玉の向きを反転できないので、反転は決済と新規建ての2つの注文に分けます。
- 部分約定は帳簿に反映しますが、計算の約定(sim)では全数量が一度に約定します。
- 日本に住む個人が Alpaca で実弾の口座を持てるか、特定口座や空売りが使えるかは未確認です。
  実弾の証券会社は、`src/core/broker/types.ts` の形に合わせて差し替えられます。
- Workers の無料プランは 1回の実行の CPU 時間が短く、寄り付き前の準備(過去20日分の足の読み込み)で足りなくなることがあります。
  有料プラン(Workers Paid)を前提にしています。
- 取引カレンダーの規則は 2016〜2026年の実績で確かめたものです。実運用では証券会社のカレンダーを正とします。

## 文書

- [要件定義](docs/requirements.md)
- [設計](docs/design.md)
- [検証の記録](docs/validation/)
- [研究と見直しの進め方](docs/research-process.md)
- [試した候補の台帳](docs/research-ledger.md)
