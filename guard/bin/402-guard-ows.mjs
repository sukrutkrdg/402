#!/usr/bin/env node
// Started by the Open Wallet Standard for every request: the context on stdin, one answer on stdout.
import { owsDecision } from "../src/ows.mjs";

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
let answer;
try {
  answer = await owsDecision(JSON.parse(Buffer.concat(chunks).toString("utf8")));
} catch {
  answer = { allow: false, reason: "402-guard: the request could not be read" };
}
process.stdout.write(JSON.stringify(answer), () => process.exit(0));
