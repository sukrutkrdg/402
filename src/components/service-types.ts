export interface ServiceParamMeta {
  name: string;
  label: string;
  placeholder: string;
  required?: boolean;
  multiline?: boolean;
}

export interface ServiceSummary {
  id: string;
  name: string;
  tagline: string;
  price: string;
  category: string;
  tags?: string[];
}

export interface ServiceMeta extends ServiceSummary {
  description: string;
  icon: string;
  params: ServiceParamMeta[];
  noFreeTier?: boolean;
}