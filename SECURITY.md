# Security

## Reporting a problem

Write to **contact@402.com.tr** and please do not open a public issue. Say what is affected, how to
reproduce it, and what an attacker could do. Never send us a private key or a seed phrase.

In scope: this repository, https://402.com.tr, and our packages, including `402-guard` and
`x402-bazaar-mcp`. There is no bug bounty.

## What has and has not been checked

- No outside security audit has been done, for the site or for 402 Guard.
- The test results in the README are our own.
- 402 Guard signs with your wallet key. Use a separate wallet with a small amount.

## Past incidents

- **Response-signing key `402cmtr-ed25519-1`, revoked.** Its private key was public in this repository from
  9 December 2026. It signed API responses and never controlled funds. Do not accept its signatures, whatever
  their timestamp. How to check the current key: [docs/response-signature.md](docs/response-signature.md).
