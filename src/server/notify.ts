/** 通知。Slack と Discord の Webhook のどちらでも受け取れる形で送る。失敗しても売買は止めない。 */

export type Notifier = (message: string) => Promise<void>;

export function webhookNotifier(
  url: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Notifier {
  if (!url) {
    return async () => {};
  }
  return async (message) => {
    try {
      await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Slack は text、Discord は content を読む。
        body: JSON.stringify({ text: message, content: message }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // 通知の失敗は記録だけに留める(呼び出し側で扱う)。
    }
  };
}
