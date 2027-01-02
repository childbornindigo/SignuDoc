export type SmsMessage = { message: string; to: string };
export type SmsSender = { send: (message: SmsMessage) => Promise<void> };

/**
 * The sender is an HTTPS endpoint taking {to, message} with an x-api-key header.
 * Null until both settings exist: no number or provider is assumed.
 */
export function createSmsSender(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SmsSender | null {
  const url = env.SMS_SEND_URL?.trim();
  const key = env.SMS_SEND_KEY?.trim();

  if (!url?.startsWith("https://") || !key) return null;

  return {
    send: async (message) => {
      const response = await fetch(url, {
        body: JSON.stringify(message),
        headers: { "content-type": "application/json", "x-api-key": key },
        method: "POST",
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        throw new Error(`The text was not accepted (${response.status}).`);
      }
    },
  };
}
