import type { CipherId, ModeId, PaddingScheme } from './index.js';
import { validatePaddingParameters } from './padding.js';

// RFC 7919, Appendix A.2. The peer cannot supply group parameters.
const prime = BigInt(
  '0xFFFFFFFFFFFFFFFFADF85458A2BB4A9AAFDC5620273D3CF1D8B9C583CE2D3695' +
  'A9E13641146433FBCC939DCE249B3EF97D2FE363630C75D8F681B202AEC4617A' +
  'D3DF1ED5D5FD65612433F51F5F066ED0856365553DED1AF3B557135E7F57C935' +
  '984F0C70E0E68B77E2A689DAF3EFE8721DF158A136ADE73530ACCA4F483A797A' +
  'BC0AB182B324FB61D108A94BB2C8E3FBB96ADAB760D7F4681D4F42A3DE394DF4' +
  'AE56EDE76372BB190B07A7C8EE0A6D709E02FCE1CDF7E2ECC03404CD28342F61' +
  '9172FE9CE98583FF8E4F1232EEF28183C3FE3B1B4C6FAD733BB5FCBC2EC22005' +
  'C58EF1837D1683B2C6F34A26C1B2EFFA886B4238611FCFDCDE355B3B6519035B' +
  'BC34F4DEF99C023861B46FC9D6E6C9077AD91D2691F7F7EE598CB0FAC186D91C' +
  'AEFE130985139270B4130C93BC437944F4FD4452E2D74DD364F2E21E71F54BFF' +
  '5CAE82AB9C9DF69EE86D2BC522363A0DABC521979B0DEADA1DBF9A42D5C4484E' +
  '0ABCD06BFA53DDEF3C1B20EE3FD59D7C25E41D2B66C62E37FFFFFFFFFFFFFFFF',
);
const order = (prime - 1n) / 2n;
const fieldBytes = 384;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface KeyExchangeContext {
  readonly chatId: string;
  readonly exchangeId: string;
  readonly creatorId: string;
  readonly contactId: string;
  readonly userId: string;
  readonly cipher: CipherId;
  readonly mode: ModeId;
  readonly padding: PaddingScheme | null;
}

export interface KeyExchange {
  readonly publicValue: string;
  deriveKey(peerPublicValue: string, context: KeyExchangeContext): Promise<Uint8Array<ArrayBuffer>>;
  destroy(): void;
}

function powerMod(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  while (exponent > 0n) {
    if (exponent & 1n) result = result * base % prime;
    base = base * base % prime;
    exponent >>= 1n;
  }
  return result;
}

function privateExponent(): bigint {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(40));
  bytes[0] |= 0x80;
  let exponent = 0n;
  for (const byte of bytes) exponent = (exponent << 8n) | BigInt(byte);
  bytes.fill(0);
  return exponent;
}

function readPeer(value: string, own: string): bigint {
  if (typeof value !== 'string' || value === own || !/^[0-9a-f]{768}$/.test(value)) {
    throw new RangeError('Invalid peer public value');
  }
  const peer = BigInt('0x' + value);
  if (peer <= 1n || peer >= prime - 1n || powerMod(peer, order) !== 1n) {
    throw new RangeError('Invalid peer public value');
  }
  return peer;
}

function sharedBytes(secret: bigint) {
  const bytes = new Uint8Array(fieldBytes);
  for (let i = bytes.length - 1; i >= 0; i--) {
    bytes[i] = Number(secret & 0xffn);
    secret >>= 8n;
  }
  return bytes;
}

function keyParameters(context: KeyExchangeContext, own: string, peer: string) {
  const { chatId, exchangeId, creatorId, contactId, userId, cipher, mode, padding } = context;
  if (![chatId, exchangeId, creatorId, contactId].every((id) => typeof id === 'string' && uuid.test(id))
    || creatorId === contactId || (userId !== creatorId && userId !== contactId)) {
    throw new RangeError('Invalid chat or participant');
  }
  if (cipher !== 'rc5' && cipher !== 'rc6') throw new RangeError('Unsupported chat cipher');
  if (mode === 'ecb' || mode === 'cbc' || mode === 'pcbc') {
    if (padding === null) throw new RangeError('Missing chat padding');
    validatePaddingParameters(cipher === 'rc5' ? 8 : 16, padding);
  } else if (!['cfb', 'ofb', 'ctr', 'random-delta'].includes(mode) || padding !== null) {
    throw new RangeError('Invalid chat mode or padding');
  }

  // Both clients encode the same transcript, regardless of who sent a value first.
  const publicValues = userId === creatorId ? [own, peer] : [peer, own];
  const transcript = JSON.stringify([
    'veil/chat-key/v1', chatId, creatorId, contactId, cipher, mode, padding, ...publicValues,
  ]);
  const encoder = new TextEncoder();
  return { salt: encoder.encode(exchangeId), transcript: encoder.encode(transcript) };
}

export function createKeyExchange(): KeyExchange {
  if (!globalThis.crypto?.subtle) throw new Error('Key exchange requires Web Crypto');
  let exponent = privateExponent();
  const publicValue = powerMod(2n, exponent).toString(16).padStart(fieldBytes * 2, '0');

  return {
    publicValue,
    async deriveKey(peerPublicValue, context) {
      if (exponent === 0n) throw new Error('Key exchange is no longer active');
      // Consume the exponent before any validation or asynchronous work.
      const secret = exponent;
      exponent = 0n;
      const peer = readPeer(peerPublicValue, publicValue);
      const { salt, transcript } = keyParameters(context, publicValue, peerPublicValue);
      const shared = sharedBytes(powerMod(peer, secret));
      const { subtle } = globalThis.crypto;
      let input: CryptoKey;
      try {
        input = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
      } finally {
        shared.fill(0);
      }
      const info = await subtle.digest('SHA-256', transcript);
      const params = { name: 'HKDF', hash: 'SHA-256', salt, info };
      return new Uint8Array(await subtle.deriveBits(params, input, 128));
    },
    destroy() {
      exponent = 0n;
    },
  };
}
