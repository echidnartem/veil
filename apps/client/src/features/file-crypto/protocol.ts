import type { CipherId, CipherProfile, PayloadOptions } from '@veil/crypto';

// Aligned for every supported RC5 and RC6 block size.
export const chunkSize = 256 * 1024;
export const lengthBytes = 8;

export interface FileCipher {
  algorithm: CipherId;
  key: Uint8Array;
  profile?: CipherProfile;
  payload: PayloadOptions;
}

export interface FileJob extends FileCipher {
  source: Blob;
  decrypt: boolean;
  parallel: boolean;
}

export interface ChunkRequest {
  offset: number;
  job?: FileJob;
}

export type ChunkResult =
  | { parts: Uint8Array<ArrayBuffer>[] }
  | { error: Error };
