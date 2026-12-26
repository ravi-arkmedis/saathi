import type { Lang } from '@saathi/channels';
import hi from './messages/hi.json' with { type: 'json' };
import en from './messages/en.json' with { type: 'json' };
import or from './messages/or.json' with { type: 'json' };
import bn from './messages/bn.json' with { type: 'json' };
import templatesData from './templates/templates.json' with { type: 'json' };

export type MessageKey = keyof typeof hi;

export const MESSAGE_CATALOGS: Record<Lang, Record<string, string>> = {
  hi,
  or,
  bn,
  en,
};

export interface TemplateDefinition {
  name: string;
  category: 'AUTHENTICATION' | 'UTILITY';
  variables: string[];
  bodies: Record<Lang, string>;
}

export const WHATSAPP_TEMPLATES = templatesData as TemplateDefinition[];

export type MissingKeyLogger = (info: { key: string; lang: Lang }) => void;

/**
 * Resolves a message key in `lang`, falling back `lang -> hi -> en` with
 * `i18n_missing` logging per SPEC 12.2 & US-701.
 */
export function t(
  lang: Lang,
  key: MessageKey,
  params: Record<string, string | number> = {},
  onMissing?: MissingKeyLogger,
): string {
  let template = MESSAGE_CATALOGS[lang]?.[key];
  if (!template) {
    onMissing?.({ key, lang });
    template = MESSAGE_CATALOGS.hi[key] ?? MESSAGE_CATALOGS.en[key] ?? key;
  }
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    params[k] !== undefined ? String(params[k]) : `{${k}}`,
  );
}

export function renderTemplateBody(
  templateName: string,
  lang: Lang,
  params: Record<string, string>,
): string {
  const tpl = WHATSAPP_TEMPLATES.find((x) => x.name === templateName);
  if (!tpl) return `[template:${templateName}]`;
  let body = tpl.bodies[lang] ?? tpl.bodies.hi ?? tpl.bodies.en;
  tpl.variables.forEach((varName, idx) => {
    const val = params[varName] ?? '';
    body = body.replaceAll(`{{${idx + 1}}}`, val);
  });
  return body;
}
