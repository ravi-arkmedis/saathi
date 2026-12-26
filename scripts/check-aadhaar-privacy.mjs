#!/usr/bin/env node
/**
 * CI privacy check (SPEC Section 16.1 & Section 17):
 * Ensures `packages/aadhaar/src/` contains zero logging calls, zero file/storage writes,
 * and zero accidental console/logger leaks of Aadhaar images, full numbers, or QR payloads.
 */
import fs from 'node:fs';
import path from 'node:path';

const AADHAAR_SRC = path.resolve(process.cwd(), 'packages/aadhaar/src');
const FORBIDDEN_PATTERNS = [
  { regex: /\bconsole\.(log|info|warn|error|debug|dir|trace)\s*\(/g, reason: 'console.* logging forbidden in packages/aadhaar' },
  { regex: /\blogger\.(info|warn|error|debug|trace|fatal)\s*\(/g, reason: 'logger.* calls forbidden in packages/aadhaar' },
  { regex: /\bprocess\.std(out|err)\.write\s*\(/g, reason: 'stdout/stderr writes forbidden in packages/aadhaar' },
  { regex: /\bfs\.(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\b/g, reason: 'filesystem writes forbidden in packages/aadhaar' },
  { regex: /\bstorage\.put\b/gi, reason: 'object storage writes forbidden in packages/aadhaar' },
];

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) files.push(...walk(full));
    else if (e.isFile() && /\.(ts|js|mjs|cjs)$/.test(e.name) && !e.name.endsWith('.test.ts')) {
      files.push(full);
    }
  }
  return files;
}

const files = walk(AADHAAR_SRC);
const violations = [];

for (const file of files) {
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const { regex, reason } of FORBIDDEN_PATTERNS) {
      regex.lastIndex = 0;
      if (regex.test(line)) {
        violations.push(`${path.relative(process.cwd(), file)}:${i + 1} — ${reason}`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error('Aadhaar privacy check FAILED:');
  for (const v of violations) console.error('  -', v);
  process.exit(1);
}

console.log(`Aadhaar privacy check passed (${files.length} source files scanned).`);
