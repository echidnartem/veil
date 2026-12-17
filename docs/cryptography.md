# Veil — Cryptographic Core

**Version:** 0.1  
**Status:** Draft

## Contents

1. [Overview](#1-overview)
2. [Parameters and defaults](#2-parameters-and-defaults)
3. [Algorithm specification](#3-algorithm-specification)
4. [Common block cipher interface](#4-common-block-cipher-interface)
5. [Padding](#5-padding)
6. [Block cipher modes](#6-block-cipher-modes)
7. [Mode and padding compatibility](#7-mode-and-padding-compatibility)
8. [Incremental encryption and decryption](#8-incremental-encryption-and-decryption)
9. [File processing in Web Workers](#9-file-processing-in-web-workers)
10. [Chat session keys](#10-chat-session-keys)
11. [Message frames](#11-message-frames)

## 1. Overview

Ronald Rivest introduced RC5 in 1994. Its design uses three operations on machine words: addition, XOR, and rotations whose distance depends on the data. RC6 extended RC5 in 1998 for the AES competition and later became a finalist. It works on four registers instead of two and adds integer multiplication to mix each word before using it to determine a rotation distance.

Veil uses the two ciphers to study how symmetric algorithms evolve. RC5 exposes the basic design in a few operations, and RC6 shows how a wider block and an extra mixing step change that design. This draft describes the TypeScript implementation in `@veil/crypto`.

## 2. Parameters and defaults

Both ciphers use the notation `w/r/b`. Here `w` is the word size in bits, `r` is the round count, and `b` is the key length in bytes. The word size determines the block size. RC5 uses two words per block, and RC6 uses four.

| Cipher | Default profile | Word size | Rounds | Key size | Block size |
| --- | --- | ---: | ---: | ---: | ---: |
| RC5 | `RC5-32/20/16` | 32 bits | 20 | 16 bytes | 64 bits |
| RC6 | `RC6-32/20/16` | 32 bits | 20 | 16 bytes | 128 bits |

**RC5.** Veil uses 20 rounds to give the default profile more margin against differential cryptanalysis than the historical 12-round profile. The 32-bit word size fits JavaScript's 32-bit operations and avoids the cost of using `bigint` on the default path. The resulting 64-bit block reaches birthday-scale collision bounds sooner than a 128-bit block in modes whose bounds depend on block size. Extra rounds do not change that limit.

**RC6.** The default follows the 128-bit key profile submitted to the AES competition. The combination of a 128-bit block, 20 rounds, and 32-bit arithmetic gives Veil a published profile to verify with test vectors while keeping word operations practical in TypeScript.

These are defaults for comparing the ciphers. Security also depends on the mode, authentication, and how much data is encrypted under one key. Explicit profile selection must match at both ends of a chat because each parameter affects the computation.

| Parameter | Accepted values | Reason |
| --- | --- | --- |
| `w` | `32` or `64` | Both are powers of two and use whole bytes. TypeScript can use unsigned 32-bit word arithmetic for `32` and masked `bigint` arithmetic for `64`. |
| `r` | Integer from `12` to `32` | The lower end admits historical RC5 fixtures. The upper bound keeps round work and key schedule size predictable. Profiles below 20 rounds are intended for compatibility tests and experiments. |
| `b` | Integer from `16` to `32` | This allows keys from 128 to 256 bits. The key input must contain exactly `b` bytes. |

The core accepts the custom profiles in the table. Chats initially use only the two default profiles, so the cipher selection identifies a fixed set of parameters for both clients. Validate the profile before key expansion. Each RC5 block contains two words, and each RC6 block contains four. With the default 32-bit words, that is 8 bytes for RC5 and 16 bytes for RC6.

Read key and input bytes into words in little-endian order and use the same order when writing output words. The first byte in each word is the least significant. For example, the bytes `01 02 03 04` form the 32-bit word `0x04030201`. This follows the cipher specifications and makes the results independent of the host byte order.

## 3. Algorithm specification

Let $M=2^w$. Word addition, subtraction, and multiplication are modulo $M$, and $\oplus$ is bitwise XOR. The notation $x\lll s$ means rotate $x$ left by $s\bmod w$ bits, and $x\ggg s$ means rotate it right by the same distance. Let $K[0],\ldots,K[b-1]$ be the key bytes and $S$ the array of round subkeys.

### Key expansion

RC5 and RC6 use the same expansion procedure with different lengths $t$ for the subkey array. RC5 uses $t=2r+2$. RC6 uses $t=2r+4$ to accommodate whitening at both ends.

**1. Pack the key into words.** Let $u$ be the number of bytes per word ($w$ divided by 8), and let $c$ be the number of words needed to hold the key, rounded up. For this step, extend $K$ to $cu$ bytes by appending zeros. Pack the bytes into $c$ little-endian words $L$.

```math
L[j] = \sum_{k=0}^{u-1} K[ju+k]\,2^{8k}
```

Here $j$ runs from 0 to $c-1$. Byte $k$ within a word contributes at bit offset $8k$.

**2. Initialize the subkey array.** Let $O(x)$ be the nearest odd integer to $x$. Here $e$ is the base of the natural logarithm and $\varphi=(1+\sqrt{5})/2$.

```math
P_w=O((e-2)2^w),\qquad Q_w=O((\varphi-1)2^w).
```

```math
S[0]=P_w,\qquad S[i]=S[i-1]+Q_w,\qquad 1\le i<t.
```

| `w` | $P_w$ | $Q_w$ |
| ---: | --- | --- |
| 32 | `0xb7e15163` | `0x9e3779b9` |
| 64 | `0xb7e151628aed2a6b` | `0x9e3779b97f4a7c15` |

Use the hexadecimal constants directly because JavaScript floating-point arithmetic cannot represent the 64-bit values exactly.

**3. Mix the key into the subkeys.** Set $A=B=i=j=0$. Repeat the following updates in order $3\max(t,c)$ times. The second update uses the new value of $A$ and the previous value of $B$.

```math
\begin{aligned}
A &\gets S[i]\gets (S[i]+A+B)\lll 3,\\
B &\gets L[j]\gets (L[j]+A+B)\lll(A+B),\\
i &\gets (i+1)\bmod t,\\
j &\gets (j+1)\bmod c.
\end{aligned}
```

### RC5

Read the two plaintext words into $(A,B)$. Add $S[0]$ to $A$ and $S[1]$ to $B$. For rounds $i=1,\ldots,r$, update the words in this order:

$$
\begin{aligned}
A &\gets ((A\oplus B)\lll B)+S[2i],\\
B &\gets ((B\oplus A)\lll A)+S[2i+1].
\end{aligned}
$$

The second update uses the new $A$. Write the final $(A,B)$ as ciphertext.

For decryption, read the ciphertext into $(A,B)$ and run rounds $i=r,\ldots,1$. Undo the update to $B$ first so the second line can use the restored value of $B$.

$$
\begin{aligned}
B &\gets ((B-S[2i+1])\ggg A)\oplus A,\\
A &\gets ((A-S[2i])\ggg B)\oplus B.
\end{aligned}
$$

Subtract $S[0]$ from $A$ and $S[1]$ from $B$, then write the plaintext words in the original order.

### RC6

Read the four plaintext words into $(A,B,C,D)$. Add $S[0]$ to $B$ and $S[1]$ to $D$. Define the multiplication step and rotation distances as follows:

$$
f(x)=x(2x+1)\pmod{2^w},\qquad
T=f(B)\lll\log_2 w,\qquad U=f(D)\lll\log_2 w.
$$

For each round $i=1,\ldots,r$, compute $T$ and $U$ from the current $B$ and $D$. Update $A$ and $C$, then rotate the four registers as a simultaneous assignment.

$$
\begin{aligned}
A &\gets ((A\oplus T)\lll U)+S[2i],\\
C &\gets ((C\oplus U)\lll T)+S[2i+1],\\
(A,B,C,D) &\gets (B,C,D,A).
\end{aligned}
$$

After the last round, add $S[2r+2]$ to $A$ and $S[2r+3]$ to $C$. Write the four words as ciphertext.

For decryption, subtract the final subkeys from $A$ and $C$ first. For rounds $i=r,\ldots,1$, undo the register rotation, then recompute $T$ and $U$ from the restored $B$ and $D$.

$$
\begin{aligned}
(A,B,C,D) &\gets (D,A,B,C),\\
T &\gets f(B)\lll\log_2 w,\\
U &\gets f(D)\lll\log_2 w,\\
C &\gets ((C-S[2i+1])\ggg T)\oplus U,\\
A &\gets ((A-S[2i])\ggg U)\oplus T.
\end{aligned}
$$

Subtract $S[0]$ from $B$ and $S[1]$ from $D$, then write the plaintext words in the original order.

### References

- Ronald L. Rivest, *The RC5 Encryption Algorithm*, 1994. See also [RFC 2040](https://www.rfc-editor.org/rfc/rfc2040) for the RC5 specification and test vectors.
- Ronald L. Rivest, M. J. B. Robshaw, R. Sidney, and Y. L. Yin, *The RC6 Block Cipher*, 1998. See also [NIST's AES development history](https://csrc.nist.gov/projects/cryptographic-standards-and-guidelines/archived-crypto-projects/aes-development).

## 4. Common block cipher interface

Both ciphers implement the same synchronous byte interface. A mode reads `blockSize` in bytes and can use either cipher through the same methods.

```ts
type CipherId = 'rc5' | 'rc6';

interface CipherProfile {
  readonly w: 32 | 64;
  readonly r: number;
  readonly b: number;
}

interface BlockCipher {
  readonly blockSize: number;
  encryptBlock(block: Uint8Array): Uint8Array<ArrayBuffer>;
  decryptBlock(block: Uint8Array): Uint8Array<ArrayBuffer>;
}

declare function createBlockCipher(
  algorithm: CipherId,
  key: Uint8Array,
  profile?: CipherProfile,
): BlockCipher;
```

- The factory uses the selected cipher's default profile when `profile` is omitted. It validates the profile and requires exactly `b` key bytes. It expands the key once per instance and keeps the resulting subkeys private. It does not modify or retain the caller's key buffer.
- Each block method accepts exactly `blockSize` bytes and returns a new `Uint8Array` of the same length. The input block remains unchanged.
- An unsupported cipher ID, an invalid profile value, or an incorrect key or block length throws `RangeError`.
- The message layer handles IVs, modes, and padding. The block cipher needs only the key, profile, and block bytes.

## 5. Padding

Use `pad(data, blockSize, scheme)` before encryption and `unpad(data, blockSize, scheme)` after decryption when the selected mode uses padding. Pass the cipher's block size in bytes. Both functions return fresh byte arrays and throw `RangeError` for invalid block sizes, unknown schemes, or detectable malformed padding. See [Mode and padding compatibility](#7-mode-and-padding-compatibility) for the payload rules.

| Scheme | ID | Bytes appended |
| --- | --- | --- |
| Zeros | `zeros` | Zero bytes up to the next block boundary. Aligned and empty inputs stay the same length. |
| ANSI X.923 | `ansi-x923` | Zero bytes followed by one byte containing the total padding length. |
| PKCS7 | `pkcs7` | Every padding byte contains the total padding length. |
| ISO 10126 | `iso10126` | Random bytes from Web Crypto followed by one byte containing the total padding length. |

The three schemes with a length byte add a full block when the input is already aligned, including empty input. ISO 10126 validates the length byte because the preceding padding bytes can have any value. A valid padding pattern does not establish message integrity.

**Recovering the original length with Zeros.** The message layer records the unpadded byte length of the entire frame, including its header, in a header field before encryption. After decrypting, it reads that field before removing padding and calls `unpad(data, blockSize, 'zeros', originalLength)`. The core checks that the supplied length is consistent with the block boundary and that every byte after it is zero. Zero bytes within the declared length remain part of the message. The header encoding is a message format detail.

## 6. Block cipher modes

Use `encryptMode(mode, cipher, data, iv?)` and `decryptMode(mode, cipher, data, iv?)` with any `BlockCipher`. Each call processes a whole byte array and returns a new array of the same length. The message layer applies padding separately when needed. Invalid mode IDs, IV lengths, block alignment, and counter overflow raise `RangeError`.

| Mode | Input | IV or initial counter block |
| --- | --- | --- |
| ECB | Complete blocks | Omit the IV. |
| CBC | Complete blocks | One block. Generate a fresh, unpredictable IV per message. |
| PCBC | Complete blocks | One block. Generate a fresh, unpredictable IV per message. |
| CFB | Partial final segment allowed | One block. Generate a fresh, unpredictable IV per message. The segment size equals the cipher's block size. |
| OFB | Partial final block allowed | One block. Use a unique IV for each message under the same key. |
| CTR | Partial final block allowed | One block containing a nonce prefix and a 32-bit counter suffix. |
| Random Delta | Partial final block allowed | One block containing the initial counter and an odd step in two equal halves. |

PCBC starts with the IV as feedback and uses the XOR of the previous plaintext and ciphertext blocks as feedback for subsequent blocks. For CFB, OFB, and CTR, a partial final block uses only the corresponding leading bytes of the encrypted feedback or counter block. See [NIST SP 800-38A](https://csrc.nist.gov/pubs/sp/800/38/a/final) for ECB, CBC, CFB, OFB, and CTR.

**CTR counter layout.** The final four bytes hold an unsigned big-endian counter. The remaining bytes are a fixed nonce prefix. The first block uses the supplied counter value and each subsequent block increments only that suffix. The core rejects an input that would require the counter to wrap. The client must allocate a unique nonce prefix for each message under the same key, including across both directions if they share a key.

**IV encoding.** Every [ciphertext fragment](architecture.md#42-encrypted-message-transfer) carries the same `iv` field for the whole message. Use JSON `null` for ECB. For all other modes, encode the original IV or initial counter block in byte order as lowercase hexadecimal, preserving leading zeros. RC5 uses 16 digits (8 bytes) and RC6 uses 32 digits (16 bytes). For Random Delta, the last byte must be odd.

**IV generation.** The client creates a new IV generator for each [chat session key](#10-chat-session-keys). One bit separates the two senders. The creator sets it to zero and the contact sets it to one.

- **CBC, PCBC, CFB, OFB.** Generate a random IV with Web Crypto, set the high bit of the first byte to the sender bit, and reject repeats under this key.
- **CTR.** The first four bytes hold the sender bit followed by a 31-bit message sequence in big-endian order. The sequence starts at a random offset and advances modulo $2^{31}$. The remaining bytes start at zero, including the block counter. After $2^{31}$ allocations the sender must reconnect.
- **Random Delta.** Generate a random initial counter and an odd step. Put the sender bit in the high bit of the step and reject repeated steps under this key.

Fragment boundaries do not restart the cipher or advance the IV on the wire. The mode API checks per-call constraints. It cannot detect reuse across messages, and these modes do not authenticate the IV or ciphertext.

### Random Delta

The IV is $I_0 \parallel \Delta$. Each half is an unsigned big-endian integer of $l$ bits, where $l$ is half the cipher block size in bits. The client supplies a random initial counter and an odd step. An odd step is coprime to $2^l$, so the sequence visits every counter value once before repeating.

For block index $i$ starting at zero, define

```math
I_i = (I_0 + i\Delta) \bmod 2^l.
```

Encode $I_i$ in the first half of the cipher block and keep $\Delta$ in the second half, with both halves in the same byte order as the IV. Encryption and decryption both XOR the input with $E_K(I_i \parallel \Delta)$. For a partial final block, use only the leading bytes needed from that output. Blocks can be computed independently, and Random Delta itself requires no padding.

For example, $I_0=10$ and $\Delta=7$ give counters 10, 17, 24, 31, and 38. The core permits modular wraparound and rejects more than $2^l$ blocks per message because the next counter would repeat.

Under one key, distinct steps give disjoint encoded counter blocks. Messages with the same step can overlap even when their initial counters differ. The sender bit and step check prevent this overlap. The [key derivation](#10-chat-session-keys) also binds each key to the selected mode.

## 7. Mode and padding compatibility

The same rules apply to RC5 and RC6. For ECB, CBC, and PCBC, select one padding scheme even if the input already fills complete blocks. CFB, OFB, CTR, and Random Delta accept partial final blocks and use no padding.

| Mode | No padding | Zeros | ANSI X.923 | PKCS7 | ISO 10126 |
| --- | --- | --- | --- | --- | --- |
| ECB | Unsupported | Allowed | Allowed | Allowed | Allowed |
| CBC | Unsupported | Allowed | Allowed | Allowed | Allowed |
| PCBC | Unsupported | Allowed | Allowed | Allowed | Allowed |
| CFB | Required | Unsupported | Unsupported | Unsupported | Unsupported |
| OFB | Required | Unsupported | Unsupported | Unsupported | Unsupported |
| CTR | Required | Unsupported | Unsupported | Unsupported | Unsupported |
| Random Delta | Required | Unsupported | Unsupported | Unsupported | Unsupported |

Use `encryptPayload(cipher, data, { mode, iv?, padding? })` and `decryptPayload(cipher, data, options, readOriginalLength?)` to apply these rules. Omit `padding` for the no-padding option. Both functions reject unsupported combinations with `RangeError`, including a missing scheme for ECB, CBC, or PCBC. The lower-level mode functions still accept raw mode input.

For Zeros, supply a `readOriginalLength` callback to `decryptPayload`. It reads the unpadded frame length from the decrypted header. The payload API passes that length to `unpad`. The message layer owns the header format.

## 8. Incremental encryption and decryption

Use `createPayloadEncryptor(cipher, options)` or `createPayloadDecryptor(cipher, options, readOriginalLength?)` to process one message in chunks. Both return a `PayloadTransform` and follow the same [mode and padding rules](#7-mode-and-padding-compatibility) as the whole-message API.

```ts
const encryptor = createPayloadEncryptor(cipher, { mode: 'cbc', iv, padding: 'pkcs7' });
for (const chunk of chunks) {
  write(encryptor.update(chunk));
}
write(encryptor.final());
```

Pass `Uint8Array` chunks in order, then call `final()` once. Each call returns a fresh byte array, which may be empty. Write the results in order, including the final bytes. Chunks can be empty or split a block. Encryption and decryption can use different chunk sizes.

- **ECB, CBC, PCBC.** Encryption emits complete blocks and pads the remainder at `final()`. Decryption holds back the last block until it can check and remove padding. Between calls, the transform keeps at most one block of input alongside the mode state.
- **CFB, OFB, CTR, Random Delta.** Each `update()` returns as many bytes as it receives. The next call resumes at the unused part of the current mask. Counter limits apply across all chunks. `final()` returns an empty array.

**Zeros.** The incremental decryptor calls `readOriginalLength` once with a copy of the first decrypted block. The length field must fit in that block. Return the unpadded length of the entire frame, including its header. For empty ciphertext the reader receives an empty array and must return zero to accept it.

After `final()` or an error, the transform rejects further calls. Discard earlier output if processing fails. A successful `final()` does not authenticate the message.

## 9. File processing in Web Workers

The browser client exposes `encryptFile(file, destination, options)` and `decryptFile(file, destination, options)` in `apps/client/src/features/file-crypto`. Each takes a `File` or `Blob` and a `WritableStream<Uint8Array<ArrayBuffer>>`. The caller supplies the key and the [mode settings](#6-block-cipher-modes) for one file.

```ts
await encryptFile(file, destination, {
  algorithm: 'rc6',
  key,
  payload: { mode: 'ctr', iv },
  signal: controller.signal,
  onProgress: (done, total) => { progress.value = total ? done / total : 1; },
});
```

Workers read 256 KiB chunks. The client schedules at most one chunk per worker in a batch, writes results in file order, and waits for the destination before starting the next batch. It uses up to four workers, limited by the reported hardware concurrency and the number of chunks. A single worker keeps one incremental transform across calls.

| Mode | Encryption | Decryption | How chunks depend on each other |
| --- | --- | --- | --- |
| ECB | Parallel | Parallel | Blocks are independent. Only the last chunk handles padding. |
| CTR, Random Delta | Parallel | Parallel | Each range starts at its block offset from the original IV. |
| CBC, CFB | Sequential | Parallel | Encryption needs the preceding ciphertext. Decryption reads that block directly from the file. |
| PCBC | Sequential | Sequential | Feedback combines the previous plaintext and ciphertext. |
| OFB | Sequential | Sequential | Each mask depends on the previous mask. |

Before reading the file, ECB, CBC and PCBC decryption reject ciphertext whose size is not a multiple of the block size. For CTR and Random Delta, `counterIvForRange(mode, iv, blockOffset, blockCount)` checks the range against the original counter capacity. Count a partial final block once. Splitting a file cannot extend the CTR counter or the Random Delta period.

**Zeros.** Only this padding scheme adds an eight-byte prefix to the input. It encodes the unpadded length, including the prefix, as an unsigned big-endian integer. Decryption removes the prefix and preserves trailing zero bytes. For parallel decryption, the worker processing the final chunk reads the first block to recover the length.

**Progress and cancellation.** The optional `onProgress(done, total)` reports input bytes after each chunk's output has been written. The client closes the destination on success and aborts it on failure or cancellation. Pass an `AbortSignal` as `signal` to cancel the operation before closing starts. Cancellation stops the workers and signals the destination to abort, even during a pending write. A sink that ignores the signal may finish that write after the operation rejects. Use a destination that can discard partial writes and wait for the promise to resolve before publishing the result.

## 10. Chat session keys

**Diffie–Hellman.** Both clients use the fixed `ffdhe3072` group from [RFC 7919, Appendix A.2](https://www.rfc-editor.org/rfc/rfc7919.html#appendix-A.2). Its estimated strength is close to the default 128-bit cipher keys, and a public value fits in one 1 KiB WebSocket command. The 3072-bit prime $p$, generator $g=2$, and subgroup order $q=(p-1)/2$ are known in advance. Peers exchange only public values. The core implements modular exponentiation in TypeScript using `bigint`.

For each [exchange](architecture.md#41-session-key-establishment), `createKeyExchange()` draws 40 bytes from Web Crypto, sets the high bit of the first byte, and reads the result as an unsigned big-endian private exponent $x$. Encode $g^x \bmod p$ as exactly 768 lowercase hexadecimal digits, including leading zeros.

`deriveKey(peerPublicValue, context)` accepts a peer value $Y$ in the same format only if it differs from the local public value, $1 < Y < p-1$, and $Y^q \bmod p = 1$ ([subgroup validation](https://www.rfc-editor.org/rfc/rfc2631.html#section-2.1.5)). It also checks lowercase UUIDs, distinct participants, local membership, the cipher, and [mode and padding compatibility](#7-mode-and-padding-compatibility). Each attempt consumes the exponent, even on failure. Call `destroy()` to abandon an unused exchange.

**Key derivation.** Both clients put the chat creator first, regardless of connection or message order. Serialize this array with `JSON.stringify` without extra whitespace. Use the chat's lowercase algorithm IDs and JSON `null` for no padding.

```ts
const transcript = JSON.stringify([
  'veil/chat-key/v1', chatId, creatorId, contactId, cipher, mode, padding,
  creatorPublicValue, contactPublicValue,
]);
```

Use Web Crypto's HKDF-SHA-256 ([RFC 5869](https://www.rfc-editor.org/rfc/rfc5869.html)) with these inputs.

| Parameter | Value |
| --- | --- |
| Input key material | $Y^x \bmod p$ as 384 unsigned big-endian bytes, padded on the left with zeros |
| Salt | UTF-8 bytes of the server's `exchangeId` UUID string, including hyphens |
| Info | Raw 32-byte SHA-256 digest of the UTF-8 transcript |
| Output | One 16-byte key for the selected default RC5 or RC6 profile |

The client keeps the key in memory for the [current connection pair](architecture.md#41-session-key-establishment) and overwrites the session key buffer when that session ends. [Decryption jobs](architecture.md#42-encrypted-message-transfer) for fully received messages can outlive the sender's connection. Their key copies stay in memory only for processing those messages. JavaScript provides no guarantee of constant-time `bigint` operations or complete erasure of secrets.

## 11. Message frames

The client encrypts the entire frame, including the file name and media type, before [fragmentation](architecture.md#42-encrypted-message-transfer). Each frame contains three fields in order.

| Field | Encoding |
| --- | --- |
| Header length | Four-byte unsigned big-endian integer counting only the JSON bytes |
| Header | UTF-8 JSON, up to 4 KiB. All messages carry `v` (1), `id` (lowercase UUIDv4), `kind` (`text` or `file`), and `size` (body bytes). Files also carry `name` and `type`. |
| Body | UTF-8 text up to 64 KiB or raw file bytes up to 256 MiB |

With Zeros padding, the [eight-byte length prefix](#9-file-processing-in-web-workers) precedes the frame. After decryption and unpadding, the receiver checks the header fields and body length before decoding text or constructing a `File`. The frame ID identifies a message in [local history](architecture.md#45-local-message-history) independently of the transport's `transferId`.
