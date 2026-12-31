import { CommandError, PluginCommand } from "@metamask/agent-wallet/plugin";
import { Flags } from "@oclif/core";
import { CHAINS, checkToken, EXIT, NoAnswer } from "../../check.js";

/** `mm` ends with 0 or 1. A script that buys after this check needs to see CAUTION and AVOID too. */
function exitWith(code) {
  // Only when mm was started for this command, not inside its interactive shell.
  if (!process.argv.slice(2).some((a) => a === "bazaar" || a === "bazaar:check")) return;
  process.once("exit", (host) => { if (host === 0 || host === 1) process.exitCode = code; });
}

export default class BazaarCheck extends PluginCommand {
  static summary = "Check a token before you buy it: SAFE, CAUTION or AVOID. Never signs or pays.";
  static description = `Sends the chain and the token address to 402.com.tr, nothing else about you or your wallet, and
checks the signature on the answer on this computer.

One free check a day per chain. More: set BAZAAR_CREDIT_TOKEN, or pay per check over x402.

Exit codes: 0 SAFE, 10 CAUTION, 20 AVOID, 3 no answer. SAFE is a result at one point in time, not a promise.`;
  static examples = [
    "<%= config.bin %> bazaar check --chain 8453 --token 0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed",
    "<%= config.bin %> bazaar check --chain solana --token EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v --json",
  ];
  static requiresAuth = false;
  static requiresInit = false;
  static flags = {
    chain: Flags.string({ description: `chain id, or solana (${Object.keys(CHAINS).join(", ")})`, required: true }),
    token: Flags.string({ description: "the token's contract address", required: true }),
  };

  pluginCommandId = "bazaar:check";

  async execute(io) {
    const { chain, token } = this.ctx.flags;
    io?.progress?.("Checking the token on 402.com.tr...");
    try {
      const result = await checkToken({ chain, token }, { creditToken: process.env.BAZAAR_CREDIT_TOKEN });
      exitWith(EXIT[result.verdict]);
      return result;
    } catch (err) {
      exitWith(EXIT.NO_ANSWER);
      if (err instanceof NoAnswer) throw new CommandError(err.code, err.message, err.hint);
      throw err;
    } finally {
      io?.progress?.();
    }
  }
}
