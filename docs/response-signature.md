# Response signature (seller-origin provenance)

Every **paid** `200` JSON response from `402.com.tr/api/x402/*` is signed, so a
reader can prove **402.com.tr issued that exact response** — not just that *a*
response was received. This is the seller-origin counterpart to the input-scoped
[decision receipt](./decision-receipt.md): the receipt says *what logic ran*; the
signature says *we produced these exact bytes, on this call*.

The signature can't live in the body (it would change the bytes it covers), so it
rides in response headers and binds to a SHA-256 of the body.

## Headers

| Header | Meaning |
|---|---|
| `x-sig-alg` | `ed25519` |
| `x-sig-keyid` | key identifier, `402cmtr-ed25519-2` |
| `x-sig-pubkey` | the signing public key, raw Ed25519 base64 (32 bytes) |
| `x-sig-ts` | ISO-8601 timestamp of signing |
| `x-sig-nonce` | per-call nonce (UUID) — makes each signature unique to the call |
| `x-sig-body-sha256` | SHA-256 (hex) of the exact response body bytes |
| `x-sig-msg` | base64 of the exact signed string (see below) |
| `x-sig` | base64 Ed25519 signature over `x-sig-msg` |

The signed string (`base64decode(x-sig-msg)`) is these six lines, newline-joined:

```
402.com.tr/response-signature/v1
<HTTP method>
<full request URL>
<x-sig-ts>
<x-sig-nonce>
sha256:<x-sig-body-sha256>
```

## The published key

`GET https://402.com.tr/.well-known/402-signing-key.json` returns the current
`publicKey` (same value as `x-sig-pubkey`), `keyId`, `alg`, and this recipe. Pin
that published key and reject a response whose `x-sig-pubkey` does not match it.

**Revoked: `402cmtr-ed25519-1`.** Its private key was public in our repository
from 9 December 2026, so anyone could sign with it. Do not accept its signatures,
whatever their timestamp. The published key file lists it under `revokedKeys`.

## Verify (two steps)

1. **Bind to the bytes:** compute `sha256(exact response body bytes)` and confirm
   it equals `x-sig-body-sha256`. (This is also the hash an ARL job pins.)
2. **Check origin:** Ed25519-verify `base64decode(x-sig)` over
   `base64decode(x-sig-msg)` using the published public key.

Both must pass. Step 1 ties the signature to the body you actually received;
step 2 ties it to 402.com.tr's key.

### Example (Node)

```js
import crypto from "node:crypto";

const res = await fetch("https://402.com.tr/api/x402/token-verdict?address=0x...&free=1");
const body = await res.text();

// 1. body hash matches
const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
if (bodyHash !== res.headers.get("x-sig-body-sha256")) throw new Error("body hash mismatch");

// 2. signature verifies against the published key
// (never trust the key in the response header on its own)
const { publicKey: pub } = await (await fetch("https://402.com.tr/.well-known/402-signing-key.json")).json();
if (res.headers.get("x-sig-pubkey") !== pub) throw new Error("signed with another key");
const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub, "base64")]);
const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
const msg = Buffer.from(res.headers.get("x-sig-msg"), "base64");
const ok = crypto.verify(null, msg, key, Buffer.from(res.headers.get("x-sig"), "base64"));
if (!ok) throw new Error("bad signature");
// ok === true → 402.com.tr issued exactly this response on this call.
```

## Notes

- Signing is additive and does not change the response body — unsigned clients
  ignore the headers and work unchanged.
- Only `200` JSON responses are signed. `402` payment challenges and error
  responses are not.
- If the signature is ever absent (the feature is disabled), treat the response
  as unsigned — origin is then unverified, exactly as before.
