import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export function PageHero({
  icon: Icon,
  eyebrow,
  title,
  description,
  children,
}: {
  icon?: LucideIcon;
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="page-hero">
      {Icon && <span className="page-hero-icon"><Icon size={20} aria-hidden="true" /></span>}
      <div className="section-eyebrow">{eyebrow}</div>
      <h1>{title}</h1>
      {description && <p>{description}</p>}
      {children}
    </section>
  );
}