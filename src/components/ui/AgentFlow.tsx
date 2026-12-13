import { ArrowDownToLine, BadgeDollarSign, FileCheck2, Signature } from "lucide-react";

const STEPS = [
  {
    icon: ArrowDownToLine,
    step: "01",
    title: "Request",
    text: "The agent calls token-verdict with a Base token address.",
    status: "HTTP",
  },
  {
    icon: BadgeDollarSign,
    step: "02",
    title: "402 + price",
    text: "The server answers with an x402 v2 challenge and the exact price: 0.03 USDC.",
    status: "402",
  },
  {
    icon: Signature,
    step: "03",
    title: "Sign",
    text: "The agent signs an EIP-3009 authorization for that amount. The private key never leaves its wallet.",
    status: "SIGN",
  },
  {
    icon: FileCheck2,
    step: "04",
    title: "Verdict + proof",
    text: "The paid retry returns the structured verdict and settlement transaction. The agent can also verify the response signature when enabled.",
    status: "200",
  },
];

export function AgentFlow() {
  return (
    <div className="agent-flow">
      <div className="agent-flow-head">
        <span>CALL LEDGER</span>
        <span>x402 v2 · example request</span>
      </div>
      {STEPS.map(({ icon: Icon, step, title, text, status }) => (
        <div className="agent-flow-row" key={step}>
          <span className="agent-flow-step">{step}</span>
          <span className="agent-flow-icon" aria-hidden="true"><Icon size={16} /></span>
          <div>
            <h3>{title}</h3>
            <p>{text}</p>
          </div>
          <span className="agent-flow-status">{status}</span>
        </div>
      ))}
    </div>
  );
}