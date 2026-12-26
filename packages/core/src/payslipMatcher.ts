// ---------------------------------------------------------------------------
// Payslip Employee Code Matcher & 1-Char Suggestion Helper (SPEC US-509 & 18)
// ---------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[n]!;
}

/**
 * Extracts an employee code like `CLI01-0147` from filename first, then PDF text.
 * Matches `<PREFIX>-<digits>` or any `[A-Z0-9]{2,10}-\d{4}` pattern.
 */
export function extractEmployeeCodeFromPayslip(
  filename: string,
  pdfText: string,
  expectedPrefix?: string,
): string | null {
  const pattern = expectedPrefix
    ? new RegExp(`(?<![A-Z0-9])(${expectedPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{3,6})(?![A-Z0-9])`, 'i')
    : /(?<![A-Z0-9])([A-Z]{2,6}\d{0,4}-\d{3,6})(?![A-Z0-9])/i;

  const fromName = filename.match(pattern);
  if (fromName?.[1]) return fromName[1].toUpperCase();

  const fromText = pdfText.match(pattern);
  if (fromText?.[1]) return fromText[1].toUpperCase();

  return null;
}

/**
 * Extracts an optional Net Pay summary line from payslip text (US-510).
 */
export function extractNetPayFromText(pdfText: string): string | null {
  const m = pdfText.match(/Net\s*Pay\s*[:-]?\s*(?:₹|Rs\.?|INR)?\s*([\d,]+(?:\.\d{2})?)/i);
  if (!m?.[1]) return null;
  return `₹${m[1]}`;
}

/**
 * Matches a parsed code against valid confirmed employee codes for the client.
 * Returns exact match OR a 1-char-distance suggestion for manual payroll fix (US-509).
 */
export function matchPayslipCode(
  parsedCode: string | null,
  validCodes: string[],
): { matchedCode: string | null; suggestedCode: string | null; reason: string | null } {
  if (!parsedCode) {
    return { matchedCode: null, suggestedCode: null, reason: 'No employee code found in filename or PDF text' };
  }
  const upper = parsedCode.toUpperCase();
  if (validCodes.includes(upper)) {
    return { matchedCode: upper, suggestedCode: null, reason: null };
  }
  const suggestion = validCodes.find((c) => editDistance(upper, c) === 1) ?? null;
  return {
    matchedCode: null,
    suggestedCode: suggestion,
    reason: suggestion
      ? `Code ${upper} not found (did you mean ${suggestion}?)`
      : `Code ${upper} does not match any confirmed worker`,
  };
}
