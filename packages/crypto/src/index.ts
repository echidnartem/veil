import { createRc5 } from './rc5.js';
import { createRc6 } from './rc6.js';

export { createRc5, createRc6 };
export { createKeyExchange, type KeyExchange, type KeyExchangeContext } from './key-exchange.js';
export { counterIvForRange, encryptMode, decryptMode, type ModeId } from './modes.js';
export { pad, unpad, type PaddingScheme } from './padding.js';
export {
  createPayloadDecryptor,
  createPayloadEncryptor,
  decryptPayload,
  encryptPayload,
  type PayloadOptions,
  type PayloadTransform,
} from './payload.js';

export type CipherId = 'rc5' | 'rc6';

export interface CipherProfile {
  readonly w: 32 | 64;
  readonly r: number;
  readonly b: number;
}

export interface BlockCipher {
  readonly blockSize: number;
  encryptBlock(block: Uint8Array): Uint8Array<ArrayBuffer>;
  decryptBlock(block: Uint8Array): Uint8Array<ArrayBuffer>;
}

export function createBlockCipher(
  algorithm: CipherId,
  key: Uint8Array,
  profile?: CipherProfile,
): BlockCipher {
  switch (algorithm) {
    case 'rc5':
      return createRc5(key, profile);
    case 'rc6':
      return createRc6(key, profile);
    default:
      throw new RangeError(`Unsupported block cipher: ${algorithm}`);
  }
}
