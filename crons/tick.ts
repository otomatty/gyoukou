import { defineScheduled } from "void";
import { Trader } from "../durable-objects/trader";

/**
 * 米国市場の時間帯(夏時間・冬時間のどちらでも収まる UTC 13:00〜21:59、月〜金)に、毎分呼ぶ。
 * 取引時間かどうか、休場日かどうかは、呼ばれた側が証券会社のカレンダーで判断する。
 */
export const cron = "* 13-21 * * MON-FRI";

export default defineScheduled(async () => {
  await Trader.get("main").tick();
});
