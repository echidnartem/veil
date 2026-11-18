# Veil — Cryptographic Core

**Version:** 0.1  
**Status:** Draft

## Contents

1. [Overview](#1-overview)
2. [Parameters and defaults](#2-parameters-and-defaults)
3. [Algorithm specification](#3-algorithm-specification)

## 1. Overview

Ronald Rivest introduced RC5 in 1994. Its design uses three operations on machine words: addition, XOR, and rotations whose distance depends on the data. RC6 extended RC5 in 1998 for the AES competition and later became a finalist. It works on four registers instead of two and adds integer multiplication to mix each word before using it to determine a rotation distance.

Veil uses the two ciphers to study how symmetric algorithms evolve. RC5 exposes the basic design in a few operations, and RC6 shows how a wider block and an extra mixing step change that design. This draft describes the planned TypeScript implementation of the block ciphers. The common interface is tracked in [OQ-002](requirements.md#oq-002).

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

These ranges are Veil's proposed limits for [OQ-001](requirements.md#oq-001). Validate the profile before key expansion. A block operation takes exactly $2w/8$ bytes for RC5 or $4w/8$ bytes for RC6. Read and write each word in little-endian order.

## 3. Algorithm specification

Let $M=2^w$. Word addition, subtraction, and multiplication are modulo $M$, and $\oplus$ is bitwise XOR. The notation $x\lll s$ means rotate $x$ left by $s\bmod w$ bits, and $x\ggg s$ means rotate it right by the same distance. Let $K[0],\ldots,K[b-1]$ be the key bytes and $S$ the array of round subkeys.

### Key expansion

RC5 and RC6 use the same expansion procedure with different lengths $t$ for the subkey array. RC5 uses $t=2r+2$. RC6 uses $t=2r+4$ to accommodate whitening at both ends.

1. Let $u=w/8$ and $c=\lceil b/u\rceil$. Pack the key bytes into $c$ little-endian words $L$. Treat missing bytes in the last word as zero.

   $$
   L[j] = \sum_{\substack{0\le k<u\\ ju+k<b}} K[ju+k]\,2^{8k},
   \qquad 0\le j<c.
   $$

2. Initialize $S$ using two odd constants. Here $\operatorname{odd}(x)$ is the nearest odd integer to $x$, $e$ is the base of the natural logarithm, and $\varphi=(1+\sqrt{5})/2$.

   $$
   P_w=\operatorname{odd}((e-2)2^w),\qquad
   Q_w=\operatorname{odd}((\varphi-1)2^w).
   $$

   $$
   S[0]=P_w,\qquad S[i]=S[i-1]+Q_w,\qquad 1\le i<t.
   $$

   | `w` | $P_w$ | $Q_w$ |
   | ---: | --- | --- |
   | 32 | `0xb7e15163` | `0x9e3779b9` |
   | 64 | `0xb7e151628aed2a6b` | `0x9e3779b97f4a7c15` |

   Use the hexadecimal constants directly because JavaScript floating-point arithmetic cannot represent the 64-bit values exactly.

3. Set $A=B=i=j=0$. Repeat the following updates in order $3\max(t,c)$ times. The second update uses the new value of $A$ and the previous value of $B$.

   $$
   \begin{aligned}
   A &\gets S[i]\gets (S[i]+A+B)\lll 3,\\
   B &\gets L[j]\gets (L[j]+A+B)\lll(A+B),\\
   i &\gets (i+1)\bmod t,\\
   j &\gets (j+1)\bmod c.
   \end{aligned}
   $$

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
