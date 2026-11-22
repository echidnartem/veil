import { createBlockCipher, type BlockCipher, type CipherId, type CipherProfile } from '@veil/crypto';

const profiles = {
  rc5: { w: 32, r: 20, b: 16 },
  rc6: { w: 32, r: 20, b: 16 },
} satisfies Record<CipherId, CipherProfile>;

const key = new Uint8Array(profiles.rc5.b);
const cipher: BlockCipher = createBlockCipher('rc5', key, profiles.rc5);
createBlockCipher('rc6', key);

// @ts-expect-error Only supported cipher IDs are accepted.
createBlockCipher('aes', key);

const block = new Uint8Array(cipher.blockSize);
const encrypted: Uint8Array<ArrayBuffer> = cipher.encryptBlock(block);
const decrypted: Uint8Array<ArrayBuffer> = cipher.decryptBlock(encrypted);

// @ts-expect-error Block operations require bytes.
cipher.encryptBlock('plaintext');

// @ts-expect-error The block size is read-only.
cipher.blockSize = decrypted.length;

// @ts-expect-error The core accepts only 32-bit and 64-bit word sizes.
const invalidProfile: CipherProfile = { ...profiles.rc5, w: 16 };
