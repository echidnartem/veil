# Veil — Software Requirements Specification

**Version:** 0.1  
**Status:** Draft

Veil is an experimental messaging application for one-to-one secret chats. A browser client connects to a networked console server. A server-side broker queue carries ciphertext fragments between participants. The client stores sent and received messages locally. RC5, RC6, and Diffie–Hellman form the cryptographic core.

## Contents

1. [Overview](#1-overview)
2. [Functional requirements](#2-functional-requirements)
3. [Quality and implementation constraints](#3-quality-and-implementation-constraints)
4. [Open design questions](#4-open-design-questions)

## 1. Overview

A **secret chat** is a conversation between an authorized user and one of their contacts. The creator selects a cipher, mode, and applicable padding scheme. Once both participants connect, their clients establish a symmetric session key through Diffie–Hellman to exchange encrypted text or files. The client handles decryption, display, and local history. The server and broker discard each ciphertext fragment once the recipient acknowledges it.

Security claims are limited to the mechanisms listed here. Peer authentication, integrity protection, and resistance to active interception require explicit design decisions. All requirements below apply unless marked **optional** or **conditional**. “Where feasible” limits the multithreading requirements.

## 2. Functional requirements

### Cryptographic core

- <a id="req-001"></a>**REQ-001 — Implement RC5**. Veil shall implement the RC5 symmetric encryption algorithm. **Check:** A project-authored RC5 implementation encrypts and decrypts data according to its documented parameter profile.
- <a id="req-002"></a>**REQ-002 — Implement RC6**. Veil shall implement the RC6 symmetric encryption algorithm. **Check:** A project-authored RC6 implementation encrypts and decrypts data according to its documented parameter profile.
- <a id="req-003"></a>**REQ-003 — Provide a common cipher interface**. The RC5 and RC6 implementations shall implement a common symmetric encryption algorithm interface. **Check:** Both algorithms can be selected through the same documented interface for encryption and decryption.
- <a id="req-004"></a>**REQ-004 — Implement Diffie–Hellman**. Veil shall implement the Diffie–Hellman key agreement protocol. **Check:** Two participating clients can establish matching shared key material through the project-authored protocol implementation.

### Accounts and contacts

- <a id="req-005"></a>**REQ-005 — Provide a console server**. Veil shall provide a console server application. **Check:** The server runs as a console application and exposes the required network interaction.
- <a id="req-006"></a>**REQ-006 — Expose a network protocol**. The server shall expose a network-accessible API for the required interaction protocols. **Check:** A client can invoke the required protocols over a network connection; a protocol may use multiple related requests.
- <a id="req-007"></a>**REQ-007 — Register users**. The server shall register a user from a login and password pair. **Check:** A registration request creates an account from a supplied login and password.
- <a id="req-008"></a>**REQ-008 — Enforce unique logins**. The server shall prevent registration of a login already used by another user. **Check:** A second registration with an existing login is rejected without creating a duplicate account.
- <a id="req-009"></a>**REQ-009 — Protect stored passwords**. The server shall store password hashes instead of plaintext passwords. **Check:** Stored account data contains a password hash and does not contain the plaintext password.
- <a id="req-010"></a>**REQ-010 — Authorize users**. The server shall authorize a registered user using a login and password pair. **Check:** Valid credentials authorize the user; invalid credentials do not.
- <a id="req-011"></a>**REQ-011 — Request contact addition**. The server shall let a user send a request to add another user as a contact. **Check:** The addressed user can receive a pending contact request.
- <a id="req-012"></a>**REQ-012 — Accept contact requests**. The server shall let an addressed user accept a pending contact request. **Check:** Accepting a pending request establishes the contact relationship.
- <a id="req-013"></a>**REQ-013 — Reject contact requests**. The server shall let an addressed user reject a pending contact request. **Check:** Rejecting a pending request does not establish the contact relationship.
- <a id="req-014"></a>**REQ-014 — Remove contacts**. The server shall let a user remove an existing contact. **Check:** The removed contact is no longer present in that user's contact list.

### Secret chats and session keys

- <a id="req-015"></a>**REQ-015 — Create a secret chat**. The server shall create a secret chat between an authorized user and that user's contact. **Check:** An authorized user can create a chat with a contact; a request for a non-contact does not create that chat.
- <a id="req-016"></a>**REQ-016 — Select the chat cipher**. The server shall let the creating user choose RC5 or RC6 for a secret chat. **Check:** A created chat records the selected algorithm from the implemented pair.
- <a id="req-017"></a>**REQ-017 — Close a secret chat**. The server shall support closing a previously created secret chat. **Check:** A closure request transitions the specified existing chat to a closed state.
- <a id="req-018"></a>**REQ-018 — Connect clients to a chat**. The server shall support connecting participating clients to a secret chat. **Check:** A participating client can connect to an existing chat.
- <a id="req-019"></a>**REQ-019 — Disconnect clients from a chat**. The server shall support disconnecting participating clients from a secret chat. **Check:** A connected participating client can be disconnected from that chat.
- <a id="req-020"></a>**REQ-020 — Establish a session key**. The system shall establish symmetric session-key material by means of its Diffie–Hellman protocol. **Check:** The participating clients obtain matching session-key material from the protocol for the selected cipher.
- <a id="req-021"></a>**REQ-021 — Distribute the session key**. The server API shall mediate key distribution by relaying public Diffie–Hellman values between secret-chat participants. **Check:** Both clients derive the same key locally without sending private exponents, the shared secret, or the session key to the server.
- <a id="req-022"></a>**REQ-022 — Handle outbound transfer requests**. The server shall process a participating client's request to transmit encrypted message data to the other participant. **Check:** An outbound request is accepted for delivery to the other chat participant.
- <a id="req-023"></a>**REQ-023 — Handle inbound transfer requests**. The server shall process a participating client's request to receive encrypted message data. **Check:** The intended participant can receive ciphertext addressed to that chat.

### Asynchronous transport

- <a id="req-024"></a>**REQ-024 — Use an asynchronous broker queue**. The server shall use a message broker that provides a queue for asynchronous client interaction. **Check:** Ciphertext transfer between participating clients passes through a broker queue, and the server handles it asynchronously.
- <a id="req-025"></a>**REQ-025 — Place the producer on the server**. The message broker's producer shall be located in the server application. **Check:** The component publishing ciphertext fragments to the broker runs in the server application.
- <a id="req-026"></a>**REQ-026 — Place the consumer on the server**. The message broker's consumer shall be located in the server application. **Check:** The component consuming ciphertext fragments from the broker runs in the server application.
- <a id="req-027"></a>**REQ-027 — Queue ciphertext fragments**. Messages entering the broker shall be fragments of ciphertext. **Check:** A broker message associated with a transfer contains a ciphertext fragment rather than plaintext message content.
- <a id="req-028"></a>**REQ-028 — Stop retaining delivered fragments**. After an encrypted fragment has been transmitted to its recipient client, the system shall not retain that fragment in storage under its control. **Check:** A fragment confirmed as transmitted to the recipient is no longer available in server-controlled or broker-controlled retained storage.
- <a id="req-029"></a>**REQ-029 — Define fragment serialization**. Veil shall define and use a documented serialization format for ciphertext fragments. **Check:** The server producer and consumer can serialize and deserialize the same fragment.

### Client controls

- <a id="req-030"></a>**REQ-030 — Provide a windowed or web client**. Veil shall provide a client application in windowed or web form. **Check:** A user can perform the required client workflows through a windowed or web user interface.
- <a id="req-031"></a>**REQ-031 — Start registration**. The client shall let a user initiate the registration protocol. **Check:** A user can submit a login and password for registration from the client.
- <a id="req-032"></a>**REQ-032 — Start authorization**. The client shall let a registered user initiate the authorization protocol. **Check:** A user can submit login and password credentials from the client.
- <a id="req-033"></a>**REQ-033 — Request a contact**. The client shall let a user initiate an add-contact request. **Check:** A user can send a request to add another user as a contact from the client.
- <a id="req-034"></a>**REQ-034 — Accept a contact request**. The client shall let a user accept a received contact request. **Check:** A user can accept a pending request from the client.
- <a id="req-035"></a>**REQ-035 — Reject a contact request**. The client shall let a user reject a received contact request. **Check:** A user can reject a pending request from the client.
- <a id="req-036"></a>**REQ-036 — Remove a contact**. The client shall let a user remove an existing contact. **Check:** A user can remove a contact from the client.
- <a id="req-037"></a>**REQ-037 — Choose a cipher when creating a chat**. The client shall let a user choose RC5 or RC6 when initiating secret-chat creation. **Check:** The chat-creation control offers the implemented pair and sends the selected cipher in the creation protocol.
- <a id="req-038"></a>**REQ-038 — Choose a mode when creating a chat**. The client shall let a user choose the encryption mode when initiating secret-chat creation. **Check:** The chat-creation control offers the required encryption modes; the selected mode is conveyed in the creation protocol and used for that chat's encryption and decryption.
- <a id="req-039"></a>**REQ-039 — Choose padding when creating a chat**. The client shall let a user choose the padding scheme when initiating secret-chat creation. **Check:** The chat-creation control offers the required padding schemes; the selected scheme is conveyed in the creation protocol and used for that chat's applicable encryption and decryption.
- <a id="req-040"></a>**REQ-040 — Join an existing chat**. The client shall let a user initiate connection to a previously created secret chat. **Check:** A user can select an existing chat and initiate connection from the client.
- <a id="req-041"></a>**REQ-041 — Leave the current chat**. The client shall let a user initiate disconnection of the user's own current connection to a secret chat. **Check:** A connected user can initiate leaving the chat from the client.

### Encryption and decryption

- <a id="req-042"></a>**REQ-042 — Generate initialization vectors**. The client shall generate an initialization vector for use with CBC, PCBC, CFB, OFB, CTR, and Random Delta modes. **Check:** Each of the six named modes obtains a client-generated IV when selected for encryption.
- <a id="req-043"></a>**REQ-043 — Accept text input**. The client shall let a user enter text to encrypt and send. **Check:** The user can type text into a text field and select it as outgoing content.
- <a id="req-044"></a>**REQ-044 — Select an input file**. The client shall let a user select a data file through a standard file-selection dialog. **Check:** The user can open the standard file-selection dialog and choose an outgoing file.
- <a id="req-045"></a>**REQ-045 — Encrypt outgoing data**. The client shall encrypt selected outgoing data using the secret chat's symmetric session key. **Check:** The selected text or file is transformed to ciphertext using the session key before transmission.
- <a id="req-046"></a>**REQ-046 — Use multiple threads for encryption where possible** *(conditional)*. Where feasible, the client shall perform encryption using multiple threads. **Check:** When the selected cipher and mode permit practical parallel work, encryption uses multiple threads; if it does not, the limitation is documented.
- <a id="req-047"></a>**REQ-047 — Support ECB mode**. The client shall support encryption and decryption using ECB mode. **Check:** Data encrypted under ECB can be decrypted under ECB with the same chat key and applicable padding.
- <a id="req-048"></a>**REQ-048 — Support CBC mode**. The client shall support encryption and decryption using CBC mode. **Check:** Data encrypted under CBC can be decrypted under CBC with the same chat key, IV, and applicable padding.
- <a id="req-049"></a>**REQ-049 — Support PCBC mode**. The client shall support encryption and decryption using PCBC mode. **Check:** Data encrypted under PCBC can be decrypted under PCBC with the same chat key, IV, and applicable padding.
- <a id="req-050"></a>**REQ-050 — Support CFB mode**. The client shall support encryption and decryption using CFB mode. **Check:** Data encrypted under CFB can be decrypted under CFB with the same chat key and mode parameters.
- <a id="req-051"></a>**REQ-051 — Support OFB mode**. The client shall support encryption and decryption using OFB mode. **Check:** Data encrypted under OFB can be decrypted under OFB with the same chat key and mode parameters.
- <a id="req-052"></a>**REQ-052 — Support CTR mode**. The client shall support encryption and decryption using CTR mode. **Check:** Data encrypted under CTR can be decrypted under CTR with the same chat key and mode parameters.
- <a id="req-053"></a>**REQ-053 — Support Random Delta mode**. The client shall support encryption and decryption using Random Delta mode. **Check:** Data encrypted under the documented Random Delta definition can be decrypted using the corresponding parameters.
- <a id="req-054"></a>**REQ-054 — Support Zeros padding**. The client shall support the Zeros padding scheme for applicable encryption and decryption operations. **Check:** A payload padded with Zeros can be encrypted and decrypted according to the documented handling of original length.
- <a id="req-055"></a>**REQ-055 — Support ANSI X.923 padding**. The client shall support the ANSI X.923 padding scheme for applicable encryption and decryption operations. **Check:** A payload padded with ANSI X.923 can be decrypted and unpadded correctly.
- <a id="req-056"></a>**REQ-056 — Support PKCS7 padding**. The client shall support the PKCS7 padding scheme for applicable encryption and decryption operations. **Check:** A payload padded with PKCS7 can be decrypted and unpadded correctly.
- <a id="req-057"></a>**REQ-057 — Support ISO 10126 padding**. The client shall support the ISO 10126 padding scheme for applicable encryption and decryption operations. **Check:** A payload padded with ISO 10126 can be decrypted and unpadded correctly.

### Messages, files, and local history

- <a id="req-058"></a>**REQ-058 — Send ciphertext from a UI button**. The client shall let a user initiate transfer of computed ciphertext to the server by pressing a UI button. **Check:** Pressing the send button starts the protocol that transmits already encrypted content to the server.
- <a id="req-059"></a>**REQ-059 — Receive ciphertext in the background**. The client shall initiate reception of ciphertext from the server in the background. **Check:** Incoming ciphertext can be received without the user manually starting each receive operation.
- <a id="req-060"></a>**REQ-060 — Decrypt received data**. The client shall decrypt received ciphertext using the symmetric session key distributed between the chat participants. **Check:** Received ciphertext is transformed back into its original content using that chat's session key.
- <a id="req-061"></a>**REQ-061 — Use multiple threads for decryption where possible** *(conditional)*. Where feasible, the client shall perform decryption using multiple threads. **Check:** When the selected cipher and mode permit practical parallel work, decryption uses multiple threads; if it does not, the limitation is documented.
- <a id="req-062"></a>**REQ-062 — Use matching decryption parameters**. The client shall decrypt received ciphertext using the encryption mode and padding scheme applied when that ciphertext was encrypted. **Check:** A received payload is recovered with its original mode and padding selection rather than a different selection.
- <a id="req-063"></a>**REQ-063 — Display active chats**. The client shall display the current user's active secret chats. **Check:** The UI presents the user's active secret-chat list.
- <a id="req-064"></a>**REQ-064 — Display text as text**. The client shall display sent and received text messages as text. **Check:** Both outbound and inbound text messages appear as readable text in the chat.
- <a id="req-065"></a>**REQ-065 — Display images as images**. The client shall display sent and received images as images. **Check:** Both outbound and inbound image messages appear as images in the chat.
- <a id="req-066"></a>**REQ-066 — Offer other files for saving**. The client shall display sent and received non-image files as UI components that allow local saving. **Check:** A non-image file message appears as a file component with a save action.
- <a id="req-067"></a>**REQ-067 — Use the standard save dialog**. The client shall use a standard file-save dialog when a user saves a received or sent file from the chat UI. **Check:** Activating a file component's save action opens the standard file-save dialog.
- <a id="req-068"></a>**REQ-068 — Persist sent messages locally**. The client shall store sent messages in a local database. **Check:** A sent message remains retrievable from the client's local database.
- <a id="req-069"></a>**REQ-069 — Persist received messages locally**. The client shall store received messages in a local database. **Check:** A received message remains retrievable from the client's local database.

### Progress, cancellation, and participant control

- <a id="req-070"></a>**REQ-070 — Show encryption progress**. The client shall show encryption progress with a ProgressBar-type UI control. **Check:** During an encryption operation, the UI displays its progress in a ProgressBar-type control.
- <a id="req-071"></a>**REQ-071 — Show decryption progress**. The client shall show decryption progress with a ProgressBar-type UI control. **Check:** During a decryption operation, the UI displays its progress in a ProgressBar-type control.
- <a id="req-072"></a>**REQ-072 — Show sending progress**. The client shall show data-transfer sending progress with a ProgressBar-type UI control. **Check:** During a send operation, the UI displays its progress in a ProgressBar-type control.
- <a id="req-073"></a>**REQ-073 — Show receiving progress**. The client shall show data-transfer receiving progress with a ProgressBar-type UI control. **Check:** During a receive operation, the UI displays its progress in a ProgressBar-type control.
- <a id="req-074"></a>**REQ-074 — Cancel encryption**. The client shall let a user initiate cancellation of an encryption operation. **Check:** A user can request cancellation while encryption is in progress, and the operation stops.
- <a id="req-075"></a>**REQ-075 — Cancel decryption**. The client shall let a user initiate cancellation of a decryption operation. **Check:** A user can request cancellation while decryption is in progress, and the operation stops.
- <a id="req-076"></a>**REQ-076 — Cancel sending**. The client shall let a user initiate cancellation of a data-sending operation. **Check:** A user can request cancellation while sending is in progress, and the operation stops.
- <a id="req-077"></a>**REQ-077 — Cancel receiving**. The client shall let a user initiate cancellation of a data-receiving operation. **Check:** A user can request cancellation while receiving is in progress, and the operation stops.
- <a id="req-078"></a>**REQ-078 — Disconnect one chat client**. The client shall let a user initiate the protocol to disconnect one client from a secret chat. **Check:** The UI can initiate a request naming one connected chat client for disconnection.
- <a id="req-079"></a>**REQ-079 — Disconnect both chat clients**. The client shall let a user initiate the protocol to disconnect both clients from a secret chat. **Check:** The UI can initiate a request to disconnect both connected chat clients.

### Optional infrastructure

- <a id="req-080"></a>**REQ-080 — Deploy with IoC and DI** *(optional)*. If the optional IoC deployment feature is selected, the server deployment stage shall use an inversion-of-control abstraction implemented as dependency injection. **Check:** For a selected deployment feature, server components are composed through a DI mechanism at deployment.
- <a id="req-081"></a>**REQ-081 — Configure optional deployment with files** *(conditional)*. If the optional IoC/DI deployment feature is selected, its deployment stage shall be configured through configuration files. **Check:** For a selected deployment feature, its deployment settings are read from configuration files.
- <a id="req-082"></a>**REQ-082 — Support configuration transformations** *(conditional)*. If the optional IoC/DI deployment feature is selected, its deployment configuration shall support transformations of the configuration files. **Check:** For a selected deployment feature, a configuration transformation changes the effective deployment settings.
- <a id="req-083"></a>**REQ-083 — Replicate broker-held data** *(optional)*. If the optional broker-replication feature is selected, the broker setup shall support replication of data held in the broker. **Check:** For a selected replication feature, broker-held message data has a replica according to the configured broker behavior.
## 3. Quality and implementation constraints

### Quality

- <a id="req-084"></a>**REQ-084 — Provide a usable interface**. The client shall provide an intuitive and convenient user interface. **Check:** A reviewer can complete registration, contacts, chat, and message workflows through discoverable UI controls without relying on undocumented commands.
- <a id="req-085"></a>**REQ-085 — Avoid application crashes**. The client shall handle operating conditions without behavior that causes an application crash. **Check:** Failures encountered during the required workflows are handled without terminating the client unexpectedly.

### Implementation constraints

- <a id="req-086"></a>**REQ-086 — Implementation language**. Veil shall not use Python as the implementation language for the client, server, or cryptographic core. **Check:** Those components are implemented in another language.
- <a id="req-087"></a>**REQ-087 — Do not use ready-made cipher implementations**. Veil shall implement RC5 and RC6 within the project rather than using ready-made cipher implementations. **Check:** The RC5 and RC6 algorithm logic is present in the project code.
- <a id="req-088"></a>**REQ-088 — Do not use a ready-made Diffie–Hellman implementation**. Veil shall implement Diffie–Hellman within the project rather than using a ready-made protocol implementation. **Check:** The Diffie–Hellman protocol logic is present in the project code.

Veil uses TypeScript for the browser client, server, and cryptographic core. See [OQ-013](#oq-013) for the approved stack. Optional IoC/DI deployment and broker replication are not baseline acceptance conditions.

## 4. Open design questions

These decisions are needed for interoperable behavior and useful acceptance tests.

- <a id="oq-001"></a>**OQ-001 — RC5 and RC6 parameter profiles.** **✅ Resolved.** Chats use the default RC5 and RC6 profiles. The core also accepts the documented custom profiles. See [Parameters and defaults](cryptography.md#2-parameters-and-defaults). **Related:** [REQ-001](#req-001), [REQ-002](#req-002), [REQ-016](#req-016), [REQ-045](#req-045), [REQ-060](#req-060).
- <a id="oq-002"></a>**OQ-002 — Common cipher interface contract.** **✅ Resolved.** Both ciphers expose the same byte oriented interface for one block. See [Common block cipher interface](cryptography.md#4-common-block-cipher-interface). **Related:** [REQ-003](#req-003), [REQ-016](#req-016), [REQ-045](#req-045), [REQ-060](#req-060).
- <a id="oq-003"></a>**OQ-003 — Diffie–Hellman parameters and validation.** **✅ Resolved.** Clients use the fixed `ffdhe3072` group. They check the peer value's encoding, range, and subgroup membership and reject their own public value. See [Chat session keys](cryptography.md#10-chat-session-keys). **Related:** [REQ-004](#req-004), [REQ-020](#req-020), [REQ-021](#req-021).
- <a id="oq-004"></a>**OQ-004 — Session-key derivation and lifecycle.** **✅ Resolved.** Clients derive a 16-byte key with HKDF-SHA-256 for each pair of connections. They discard the key when either participant disconnects or the chat closes. Rejoining requires a fresh exchange. See [Session Key Establishment](architecture.md#41-session-key-establishment). **Related:** [REQ-020](#req-020), [REQ-021](#req-021), [REQ-045](#req-045), [REQ-060](#req-060).
- <a id="oq-005"></a>**OQ-005 — Random Delta definition.** **✅ Resolved.** The IV contains the initial counter and an odd step in two equal halves. Each cipher input contains the current counter followed by the same step. See [Random Delta](cryptography.md#random-delta). **Related:** [REQ-042](#req-042), [REQ-053](#req-053), [REQ-062](#req-062).
- <a id="oq-006"></a>**OQ-006 — Mode parameters and IV conventions.** **✅ Resolved.** Each fragment carries the original IV or initial counter block in lowercase hexadecimal. ECB uses JSON `null`. See [Block cipher modes](cryptography.md#6-block-cipher-modes) for the layout and validation rules. **Related:** [REQ-042](#req-042), [REQ-048](#req-048), [REQ-049](#req-049), [REQ-050](#req-050), [REQ-051](#req-051), [REQ-052](#req-052), [REQ-053](#req-053), [REQ-062](#req-062).
- <a id="oq-007"></a>**OQ-007 — Padding applicability across modes.** **✅ Resolved.** Select one of the four padding schemes for ECB, CBC, or PCBC. Omit padding for CFB, OFB, CTR, and Random Delta. See [Mode and padding compatibility](cryptography.md#7-mode-and-padding-compatibility). **Related:** [REQ-038](#req-038), [REQ-039](#req-039), [REQ-047](#req-047), [REQ-048](#req-048), [REQ-049](#req-049), [REQ-050](#req-050), [REQ-051](#req-051), [REQ-052](#req-052), [REQ-053](#req-053), [REQ-054](#req-054), [REQ-055](#req-055), [REQ-056](#req-056), [REQ-057](#req-057), [REQ-062](#req-062).
- <a id="oq-008"></a>**OQ-008 — Recovering data length under Zeros padding.** **✅ Resolved.** The encrypted frame header records the unpadded frame length, which the receiver passes to the padding API. See [Padding](cryptography.md#5-padding). **Related:** [REQ-054](#req-054), [REQ-060](#req-060), [REQ-062](#req-062), [REQ-064](#req-064), [REQ-065](#req-065), [REQ-066](#req-066).
- <a id="oq-009"></a>**OQ-009 — Password hashing and authorization state.** **✅ Resolved.** The server uses scrypt (`N = 32768`, `r = 8`, `p = 3`) with a random 16-byte salt and a 32-byte hash per account. Sign-in issues an opaque session cookie backed by PostgreSQL. Sessions expire after eight hours. Signing in again replaces the current browser's session, and signing out revokes it. See [Account authentication](architecture.md#43-account-authentication). **Related:** [REQ-009](#req-009), [REQ-010](#req-010), [REQ-015](#req-015), [REQ-022](#req-022), [REQ-023](#req-023).
- <a id="oq-010"></a>**OQ-010 — Fragment serialization and delivery boundary.** **✅ Resolved.** Each UTF-8 JSON fragment carries up to 48 KiB of ciphertext encoded as Base64. The recipient's acknowledgment marks delivery and triggers removal from the server and broker. See [Encrypted Message Transfer](architecture.md#42-encrypted-message-transfer). **Related:** [REQ-022](#req-022), [REQ-023](#req-023), [REQ-024](#req-024), [REQ-027](#req-027), [REQ-028](#req-028), [REQ-029](#req-029).
- <a id="oq-011"></a>**OQ-011 — Interrupted and repeated transfers.** **✅ Resolved.** Each sender waits for one acknowledgment at a time and retries twice. Receivers discard duplicates. Cancellation and disconnects discard partial transfers. Reconnecting requires fresh encryption. See [Encrypted Message Transfer](architecture.md#42-encrypted-message-transfer). **Related:** [REQ-022](#req-022), [REQ-023](#req-023), [REQ-024](#req-024), [REQ-027](#req-027), [REQ-028](#req-028), [REQ-029](#req-029), [REQ-058](#req-058), [REQ-059](#req-059), [REQ-073](#req-073), [REQ-076](#req-076), [REQ-077](#req-077).
- <a id="oq-012"></a>**OQ-012 — Disconnect authority and effect.** **✅ Resolved.** Either participant can leave. Only the creator can disconnect one or both participants. They can rejoin until either participant permanently closes the chat. See [Chat connections](architecture.md#44-chat-connections) and [OQ-004](#oq-004) for the effect on session keys. **Related:** [REQ-017](#req-017), [REQ-018](#req-018), [REQ-019](#req-019), [REQ-020](#req-020), [REQ-021](#req-021), [REQ-041](#req-041), [REQ-078](#req-078), [REQ-079](#req-079).
- <a id="oq-013"></a>**OQ-013 — Platform and implementation stack.** **✅ Resolved.** Veil uses React and Vite for the browser client and NestJS on Node.js for the server. Both use TypeScript and communicate over REST and WebSocket. RabbitMQ carries ciphertext fragments, PostgreSQL stores server metadata, and IndexedDB stores local message history. See [Key Architectural Decisions](architecture.md#5-key-architectural-decisions). **Related:** [REQ-005](#req-005), [REQ-006](#req-006), [REQ-024](#req-024), [REQ-030](#req-030), [REQ-068](#req-068), [REQ-069](#req-069), [REQ-086](#req-086).
- <a id="oq-014"></a>**OQ-014 — Local message-store design.** **✅ Resolved.** IndexedDB stores text and `File` objects by account, chat, sender, and message ID. [Local history](architecture.md#45-local-message-history) is unencrypted and readable by anyone with access to the browser profile's site data. **Related:** [REQ-064](#req-064), [REQ-065](#req-065), [REQ-066](#req-066), [REQ-067](#req-067), [REQ-068](#req-068), [REQ-069](#req-069).
- <a id="oq-015"></a>**OQ-015 — Transfer limits and progress semantics.** **✅ Resolved.** The client accepts up to 64 KiB of UTF-8 text or a 256 MiB attachment per message. The [transport](architecture.md#42-encrypted-message-transfer) permits up to 4 GiB of ciphertext. Encryption and decryption progress tracks input bytes. The sender counts acknowledged bytes and the recipient counts received bytes. No minimum throughput is required. **Related:** [REQ-044](#req-044), [REQ-045](#req-045), [REQ-058](#req-058), [REQ-059](#req-059), [REQ-060](#req-060), [REQ-070](#req-070), [REQ-071](#req-071), [REQ-072](#req-072), [REQ-073](#req-073), [REQ-074](#req-074), [REQ-075](#req-075), [REQ-076](#req-076), [REQ-077](#req-077).
- <a id="oq-016"></a>**OQ-016 — Security claims and threat model:** What security properties, if any, beyond encryption, password hashing, and Diffie–Hellman are required? Claims such as peer authentication, resistance to active interception, or authenticated encryption would require additional design and tests. **Related:** [REQ-004](#req-004), [REQ-009](#req-009), [REQ-020](#req-020), [REQ-021](#req-021), [REQ-024](#req-024), [REQ-027](#req-027), [REQ-045](#req-045), [REQ-060](#req-060).
