const exchangeIdPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

export type ChatCommand =
  | { type: 'leave' }
  | { type: 'disconnect'; target: string }
  | { type: 'key-exchange'; exchangeId: string; publicValue: string };

export function parseChatCommand(data: string): ChatCommand | undefined {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return;
  }
  if (!message || typeof message !== 'object' || !('type' in message)) return;
  if (message.type === 'leave') return { type: 'leave' };
  if (message.type === 'disconnect' && 'target' in message && typeof message.target === 'string') {
    return { type: 'disconnect', target: message.target };
  }
  if (message.type !== 'key-exchange' || Object.keys(message).length !== 3
    || !('exchangeId' in message) || !('publicValue' in message)) return;

  const { exchangeId, publicValue } = message;
  // Clients validate the group. The relay only accepts fixed-width ffdhe3072 values.
  if (typeof exchangeId !== 'string' || !exchangeIdPattern.test(exchangeId)) return;
  if (typeof publicValue !== 'string' || !/^[\da-f]{768}$/.test(publicValue) || /^0+[01]$/.test(publicValue)) return;
  return { type: 'key-exchange', exchangeId, publicValue };
}
