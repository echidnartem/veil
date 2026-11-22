export { createRc5 } from './rc5.js';
export { createRc6 } from './rc6.js';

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
