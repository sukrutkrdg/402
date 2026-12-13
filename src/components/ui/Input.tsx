import type { InputHTMLAttributes } from "react";

export function Input({
  label,
  hint,
  id,
  className = "",
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; id: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className={className} {...props} />
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}