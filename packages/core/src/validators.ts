// ---------------------------------------------------------------------------
// Validators, Parsers & Indian Name Matching (SPEC 10.2)
// ---------------------------------------------------------------------------

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UAN_REGEX = /^\d{12}$/;
const ESIC_REGEX = /^\d{10}$/;

export function isValidPan(pan: string): boolean {
  return PAN_REGEX.test(pan.trim().toUpperCase());
}

export function isValidIfsc(ifsc: string): boolean {
  return IFSC_REGEX.test(ifsc.trim().toUpperCase());
}

export function isValidUan(uan: string): boolean {
  return UAN_REGEX.test(uan.trim());
}

export function isValidEsicNumber(esic: string): boolean {
  return ESIC_REGEX.test(esic.trim());
}

/**
 * Normalises a 10-digit Indian mobile number or +91/91-prefixed input to E.164 `+91XXXXXXXXXX`.
 * Returns null if invalid.
 */
export function normaliseIndianMobile(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  let ten: string;
  if (digits.length === 10) {
    ten = digits;
  } else if (digits.length === 12 && digits.startsWith('91')) {
    ten = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    ten = digits.slice(1);
  } else {
    return null;
  }
  if (!/^[6-9]\d{9}$/.test(ten)) return null;
  return `+91${ten}`;
}

/**
 * Formats an employee code per SPEC 10.2.14: `<PREFIX>-<NNNN>` (zero-padded to 4 digits).
 */
export function formatEmployeeCode(prefix: string, seqNumber: number): string {
  const cleanPrefix = prefix.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(cleanPrefix)) {
    throw new Error(`Invalid employee code prefix: ${prefix}`);
  }
  if (!Number.isInteger(seqNumber) || seqNumber < 1) {
    throw new Error(`Invalid employee code sequence number: ${seqNumber}`);
  }
  return `${cleanPrefix}-${String(seqNumber).padStart(4, '0')}`;
}

// ---------------------------------------------------------------------------
// Bank Details Message Parser (US-308: parse account, IFSC, name in any order)
// ---------------------------------------------------------------------------

export interface ParsedBankDetails {
  accountNumber: string;
  ifsc: string;
  holderName: string;
}

export function parseBankDetailsMessage(text: string): ParsedBankDetails | null {
  const cleaned = text.replace(/[,;\n\r|]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;

  const tokens = cleaned.split(' ');
  let ifsc: string | null = null;
  let accountNumber: string | null = null;
  const remaining: string[] = [];

  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    const upper = tok.toUpperCase();

    if (!ifsc && IFSC_REGEX.test(upper)) {
      ifsc = upper;
      continue;
    }

    if (!accountNumber && /^\d{9,18}$/.test(tok)) {
      accountNumber = tok;
      continue;
    }

    // Skip common label noise words like "AC", "A/C", "IFSC:", "Name:"
    if (/^(AC|ACCOUNT|ACC|NO|NUMBER|IFSC|NAME|HOLDER|BANK)$/i.test(tok)) {
      continue;
    }

    if (tok.length > 0) {
      remaining.push(rawTok);
    }
  }

  const holderName = remaining
    .join(' ')
    .replace(/^(name|holder|account\s*holder)\s*[:-]?\s*/i, '')
    .trim();

  if (!ifsc || !accountNumber || holderName.length < 2) {
    return null;
  }

  return { accountNumber, ifsc, holderName };
}

// ---------------------------------------------------------------------------
// Indian Name Match Scorer (SPEC 10.2.9)
// ---------------------------------------------------------------------------

const HONORIFICS = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'shri',
  'sri',
  'smt',
  'shrimati',
  'kumari',
  'km',
  'dr',
  'md',
  'mohd',
  'mohammad',
  'muhammad',
  'late',
]);

function phoneticNormaliseToken(token: string): string {
  let s = token.toLowerCase().replace(/[^a-z]/g, '');
  // Common Indian English transliteration variants (SPEC 10.2.9)
  s = s.replace(/ksh/g, 'x');
  s = s.replace(/ph/g, 'f');
  s = s.replace(/sh/g, 's');
  s = s.replace(/ee/g, 'i');
  s = s.replace(/oo/g, 'u');
  s = s.replace(/w/g, 'v');
  s = s.replace(/y$/g, 'i');
  // Collapse double letters (e.g. "sunneel" -> "sunil", "mohammed" -> "mohamed")
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}

function normaliseNameTokens(name: string): string[] {
  const cleaned = name
    .toLowerCase()
    .replace(/[.,/_-]+/g, ' ')
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];

  return cleaned
    .split(' ')
    .filter((tok) => tok.length > 0 && !HONORIFICS.has(tok))
    .map(phoneticNormaliseToken)
    .filter((tok) => tok.length > 0);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n]!;
}

function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  // Initial match (e.g. "k" matches "kumar", "s" matches "sunil")
  if ((a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b))) {
    return 0.92;
  }
  const dist = levenshtein(a, b);
  const maxLen = Math.max(a.length, b.length);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * Computes a deterministic 0–100 name match score between Aadhaar name and
 * bank/PAN name per SPEC 10.2.9:
 * - Ignores case, punctuation, extra spaces, honorifics
 * - Handles common Indian spelling variants (ee/i, oo/u, w/v, sh/s, double letters)
 * - Supports initials and optional middle names (e.g., "Sunil Yadav" vs "SUNEEL KUMAR YADAV" >= 90)
 * - Threshold: >= 90 passes automatically.
 */
export function scoreNameMatch(nameA: string, nameB: string): number {
  const tokensA = normaliseNameTokens(nameA);
  const tokensB = normaliseNameTokens(nameB);

  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  // Compare shorter token set against longer token set so an optional middle name
  // ("Sunil Yadav" vs "Suneel Kumar Yadav") does not penalise an exact first+last match.
  const [shorter, longer] =
    tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];

  const used = new Set<number>();
  let totalSim = 0;

  for (const sTok of shorter) {
    let bestIdx = -1;
    let bestSim = 0;
    for (let j = 0; j < longer.length; j++) {
      if (used.has(j)) continue;
      const sim = tokenSimilarity(sTok, longer[j]!);
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && bestSim > 0) {
      used.add(bestIdx);
      totalSim += bestSim;
    }
  }

  const baseScore = (totalSim / shorter.length) * 100;

  // Small penalty if there are many unmatched extra tokens (prevents "R" matching 4-word unrelated name)
  const extraTokens = longer.length - shorter.length;
  const extraPenalty =
    shorter.length === 1 && extraTokens > 0
      ? extraTokens * 15
      : Math.max(0, extraTokens - 1) * 8;

  return Math.max(0, Math.min(100, Math.round(baseScore - extraPenalty)));
}

export const BANK_NAME_MATCH_PASS_THRESHOLD = 90;

// ---------------------------------------------------------------------------
// IST Quiet Hours Helpers (SPEC 10.2.17 & 10.2.20)
// ---------------------------------------------------------------------------

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function getIstHour(date: Date = new Date()): number {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return ist.getUTCHours();
}

/**
 * Quiet hours: 21:00–08:00 IST (no business-initiated messages).
 */
export function isQuietHoursIst(date: Date = new Date()): boolean {
  const hour = getIstHour(date);
  return hour >= 21 || hour < 8;
}

/**
 * If `date` falls inside quiet hours, returns the next 08:00 IST timestamp;
 * otherwise returns `date` unchanged.
 */
export function nextAllowedSendTimeIst(date: Date = new Date()): Date {
  if (!isQuietHoursIst(date)) return date;
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const hour = ist.getUTCHours();
  const nextIst = new Date(ist.getTime());
  if (hour >= 21) {
    nextIst.setUTCDate(nextIst.getUTCDate() + 1);
  }
  nextIst.setUTCHours(8, 0, 0, 0);
  return new Date(nextIst.getTime() - IST_OFFSET_MS);
}
