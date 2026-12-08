/**
 * 売買を受け持つ Durable Object。
 *
 * 呼び出しは1つずつ順に処理されるので、定期実行が重なっても同じ足を二度処理しない。
 * 状態(帳簿、戦略、当日の進み具合)は呼び出しのたびに保存される。
 */

import { defineDurableState } from "void/durable";
import { buildConfig } from "../src/server/config";
import type { EnvLike } from "../src/server/config";
import { webhookNotifier } from "../src/server/notify";
import { TraderRuntime, initialState } from "../src/server/runtime";
import type { TraderState } from "../src/server/runtime";
import { paperStageDecision } from "../src/server/stage";
import { D1Store } from "../src/server/store";
import type { D1Like } from "../src/server/store";

type TraderEnv = EnvLike & { DB: D1Like };

function newState(): TraderState {
  return initialState(crypto.randomUUID().replaceAll("-", "").slice(0, 8));
}

function runtimeFor(context: { state: TraderState; env: unknown }): TraderRuntime {
  const env = context.env as TraderEnv;
  const config = buildConfig(env);
  return new TraderRuntime(config, context.state, {
    store: new D1Store(env.DB),
    notify: webhookNotifier(env.NOTIFY_WEBHOOK_URL),
    keyId: env.ALPACA_API_KEY_ID,
    secretKey: env.ALPACA_API_SECRET_KEY,
    stageGatePassed: async () => (await paperStageDecision(env.DB as never)).passed,
  });
}

export const Trader = defineDurableState({
  name: "trader",
  initialState: newState,
  methods: {
    /** 毎分の処理。足が遅れているときは、数秒後にもう一度自分を起こす。 */
    async tick(context) {
      const result = await runtimeFor(context).tick();
      if (result.retryInMs !== null) {
        await context.setAlarm(Date.now() + result.retryInMs);
      }
      return result;
    },
    status(context) {
      const runtime = runtimeFor(context);
      return {
        ...runtime.status(),
        modeNote: buildConfig(context.env as unknown as TraderEnv).modeNote,
      };
    },
    control(context, action: "pause" | "resume" | "flatten" | "kill" | "reset") {
      return runtimeFor(context).control(action);
    },
    /** デモの仮の時刻を進める。 */
    async demoAdvance(context, options: { minutes?: number; untilDayDone?: boolean }) {
      await runtimeFor(context).demoAdvance(options);
    },
    /** デモをやり直す。記録(D1)は消さない。 */
    resetDemo(context) {
      const config = buildConfig(context.env as unknown as TraderEnv);
      if (config.mode !== "demo") {
        throw new Error("デモのときだけ使えます");
      }
      context.state = newState();
    },
  },
  async alarm(context) {
    const result = await runtimeFor(context).tick();
    if (result.retryInMs !== null) {
      await context.setAlarm(Date.now() + result.retryInMs);
    }
  },
});

export default Trader;
