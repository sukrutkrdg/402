import type { Metadata } from "next";
import { ShieldCheck } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";
import { CANON_VERSION, SIGNING_KEY_ID } from "@/lib/response-signature";

export const metadata: Metadata = {
  ...pageMetadata({
    path: "/docs/response-signature",
    title: "Response signatures — x402 Bazaar",
    description:
      "Every paid 200 JSON response from 402.com.tr is signed with Ed25519. How to verify that a response really came from us.",
  }),
};

function H({ children }: { children: React.ReactNode }) {
  return <h2 className="legal-heading">{children}</h2>;
}

const VERIFY_JS = `import crypto from "node:crypto";

const res = await fetch(url, { headers: { /* your x402 payment */ } });
const body = await res.text();                 // the exact bytes you received
const h = (n) => res.headers.get(n);

// 1. the signature covers these exact bytes
const hash = crypto.createHash("sha256").update(body, "utf8").digest("hex");
if (hash !== h("x-sig-body-sha256")) throw new Error("body changed");

// 2. it was signed by the published key (fetch it once and pin it)
const { publicKey } = await (await fetch("https://402.com.tr/.well-known/402-signing-key.json")).json();
const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKey, "base64")]);
const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
const msg = Buffer.from(h("x-sig-msg"), "base64");
const ok = crypto.verify(null, msg, key, Buffer.from(h("x-sig"), "base64"));`;

export default function ResponseSignaturePage() {
  return (
    <article className="legal-page">
      <PageHero
        icon={ShieldCheck}
        eyebrow="Docs"
        title="Response signatures"
        description="Prove that a paid response came from 402.com.tr and was not changed on the way."
      />
      <div className="legal-body">
        <p>
          Every paid <strong>200 JSON</strong> response is signed with an Ed25519 key. The signature travels in
          response headers, because putting it in the body would change the bytes it signs. 402 challenges, errors
          and non-JSON responses are not signed.
        </p>

        <H>Public key</H>
        <p>
          The key is published at{" "}
          <a className="page-link" href="/.well-known/402-signing-key.json">
            /.well-known/402-signing-key.json
          </a>{" "}
          (key id <code>{SIGNING_KEY_ID}</code>, raw 32-byte Ed25519 public key, base64). Each response also carries
          it in <code>x-sig-pubkey</code>; check it against the published key instead of trusting the header alone.
        </p>
        <p>
          <strong>Key 402cmtr-ed25519-1 is revoked.</strong> Its private key was public in our repository from 9 December
          2026, so anyone could sign with it. Do not accept its signatures, whatever their timestamp.
        </p>

        <H>Headers</H>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li><code>x-sig-alg</code>: <code>ed25519</code></li>
          <li><code>x-sig-keyid</code>: which key signed it</li>
          <li><code>x-sig-pubkey</code>: the public key, base64</li>
          <li><code>x-sig-ts</code>, <code>x-sig-nonce</code>: time of signing and a per-call nonce</li>
          <li><code>x-sig-body-sha256</code>: SHA-256 (hex) of the exact response body</li>
          <li><code>x-sig-msg</code>: the exact signed message, base64</li>
          <li><code>x-sig</code>: the signature, base64</li>
        </ul>

        <H>What is signed</H>
        <p>
          The signed message is these six lines joined with <code>\n</code>: <code>{CANON_VERSION}</code>, the HTTP
          method, the full request URL, the timestamp, the nonce, and <code>sha256:</code> followed by the body hash.
          Decode <code>x-sig-msg</code> to see it.
        </p>

        <H>How to verify</H>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>Compute SHA-256 of the exact body bytes you received and compare it with <code>x-sig-body-sha256</code>.</li>
          <li>Verify <code>x-sig</code> over the decoded <code>x-sig-msg</code> with the published public key.</li>
          <li>Optionally check that the URL and timestamp inside the message match your request.</li>
        </ol>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-black/40 p-4 text-[12px] leading-relaxed">
          <code>{VERIFY_JS}</code>
        </pre>

        <H>What it proves</H>
        <p>
          A valid signature shows that 402.com.tr produced this body for this URL at this time. Keep the body and the
          headers together and anyone can check it later, for example to show why an agent was allowed to sign a swap.
          It does not prove that the data inside is correct; it proves who said it.
        </p>
      </div>
    </article>
  );
}
