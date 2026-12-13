import type { ReactNode } from "react";
import { verdictPresentation } from "./verdict";

export function VerdictBadge({
  data,
  className = "",
}: {
  data: Record<string, unknown> | null | undefined;
  className?: string;
}) {
  const verdict = verdictPresentation(data);
  return (
    <span className={`verdict-badge verdict-${verdict.tone} ${className}`}>
      <span className="verdict-dot" aria-hidden="true" />
      {verdict.label.replace(/_/g, " ")}
    </span>
  );
}

export function VerdictResult({
  data,
  children,
  title = "token-verdict",
}: {
  data: Record<string, unknown>;
  children?: ReactNode;
  title?: string;
}) {
  const verdict = verdictPresentation(data);
  return (
    <div className="verdict-result">
      <div className="verdict-result-head">
        <span>{title}</span>
        <VerdictBadge data={data} />
      </div>
      <div className={`verdict-hero verdict-${verdict.tone}`}>{verdict.label.replace(/_/g, " ")}</div>
      {children}
    </div>
  );
}