import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import templates from './templates/templates.json' with { type: 'json' };

function csvEscape(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function generateMetaTemplatesCsv(): string {
  const header = ['template_name', 'category', 'language', 'variables', 'body'];
  const rows: string[] = [header.join(',')];

  for (const tpl of templates) {
    for (const [lang, body] of Object.entries(tpl.bodies)) {
      rows.push(
        [
          csvEscape(tpl.name),
          csvEscape(tpl.category),
          csvEscape(lang),
          csvEscape(tpl.variables.join('|')),
          csvEscape(body),
        ].join(','),
      );
    }
  }
  return rows.join('\n') + '\n';
}

// Run as CLI script when executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const outDir = path.resolve(process.cwd(), '../../docs');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'whatsapp-templates-meta.csv');
  fs.writeFileSync(outFile, generateMetaTemplatesCsv(), 'utf8');
  console.log(`Exported ${templates.length * 4} template rows to ${outFile}`);
}
