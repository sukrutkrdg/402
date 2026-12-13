import type { ReactNode } from "react";

export function Section({
  children,
  className = "",
  id,
  eyebrow,
  title,
  description,
}: {
  children: ReactNode;
  className?: string;
  id?: string;
  eyebrow?: string;
  title?: string;
  description?: string;
}) {
  return (
    <section id={id} className={`section-block ${className}`}>
      {(eyebrow || title || description) && (
        <div className="section-heading">
          <div>
            {eyebrow && <div className="section-eyebrow">{eyebrow}</div>}
            {title && <h2>{title}</h2>}
          </div>
          {description && <p>{description}</p>}
        </div>
      )}
      {children}
    </section>
  );
}