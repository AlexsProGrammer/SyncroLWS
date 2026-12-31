import { t as tr } from '@/i18n';
import type { AggFn, AxisConfig, CategoryMapping, PreprocessConfig, YSeriesItem } from '../components/AxisConfigurator';

// ── Types ──────────────────────────────────────────────────────────────────────

/** Raw row returned by the aggregation SQL query. */
export interface AggRow {
  x_val: string;
  [key: string]: string | number | null;
}

/**
 * Un-aggregated row fetched when any preprocessing config is active.
 * Cell values arrive as raw strings so JavaScript can apply regex transforms.
 */
export interface RawRow {
  x_val: string | null;
  [key: string]: string | null;
}

/**
 * Discriminated union returned by `buildAggregationQuery`.
 * Callers branch on `mode` to choose between the fast SQL-aggregate path
 * and the JS preprocessing pipeline.
 */
export type QueryDescriptor =
  | { mode: 'aggregated'; sql: string; countSql: string; limit: number; params: [string] }
  | { mode: 'raw';        sql: string; countSql: string; limit: number; params: [string] };

export const MAX_ROWS = 10_000;
export const MAX_GROUPS = 500;

/** Numbers by value, before everything else; the rest as text. */
function orderBy(x: string): string {
  const numeric = `(${x} GLOB '*[0-9]*' AND ${x} NOT GLOB '*[^0-9.eE+-]*')`;
  return `ORDER BY NOT ${numeric}, CASE WHEN ${numeric} THEN CAST(${x} AS REAL) END, ${x}`;
}

/** The same order for keys grouped in JavaScript. */
function compareX(a: string, b: string): number {
  const [na, nb] = [Number(a), Number(b)];
  if (a.trim() && b.trim() && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a.localeCompare(b, undefined, { numeric: true });
}

/** How many rows or groups there are without the limit. */
function countQuery(x: string, what: string): string {
  return `SELECT COUNT(${what}) AS n FROM analytics_raw_records
    WHERE dataset_id = ? AND ${x} IS NOT NULL AND ${x} != ''`;
}

/**
 * Unified data point consumed by recharts `ComposedChart`.
 * Dynamic y fields are indexed as `y_0`, `y_1`, etc.
 */
export interface ChartPoint {
  x: string;
  [key: string]: string | number;
}

// ── SQL builder ────────────────────────────────────────────────────────────────

/**
 * Generates a SQLite CASE expression that maps categorical string values to
 * their configured numeric weights.
 *
 * Keys are sanitised by escaping single-quote characters (SQL standard) to
 * prevent injection risk in CASE WHEN literals. Weights are serialised via
 * `Number().toFixed(1)` — always a safe float string, never user input.
 */
function compileCategoricalExpr(colIndex: number, mapping: CategoryMapping): string {
  const entries = Object.entries(mapping);
  // SQLite requires at least one WHEN clause; return a safe literal when the
  // mapping dictionary is empty (no rules configured yet).
  if (entries.length === 0) return '0.0';
  const whenClauses = entries
    .map(([key, weight]) => {
      const safeKey = key.replace(/'/g, "''");
      const safeWeight = Number(weight).toFixed(1);
      return `WHEN '${safeKey}' THEN ${safeWeight}`;
    })
    .join(' ');
  return `CASE json_extract(cells, '$[${colIndex}]') ${whenClauses} ELSE 0.0 END`;
}

/**
 * Produces the SQLite aggregate expression for a single Y column.
 *
 * For numeric mode: `json_extract(cells, '$[N]')` dereferences the Nth element
 * of the JSON array stored in the `cells` TEXT column. For AVG and SUM the
 * extracted string is cast to REAL; COUNT counts non-NULL occurrences.
 *
 * For categorical mode: delegates to `compileCategoricalExpr` to build a
 * polymorphic CASE expression that translates string codes to numeric weights
 * before aggregation. Keys are SQL-escaped; weights are always safe floats.
 */
function aggExpr(s: YSeriesItem, colIndex: number): string {
  if (s.mode === 'categorical') {
    return `${s.agg}(${compileCategoricalExpr(colIndex, s.mappingRules)})`;
  }
  if (s.agg === 'COUNT') {
    return `CAST(COUNT(json_extract(cells, '$[${colIndex}]')) AS REAL)`;
  }
  return `CAST(${s.agg}(CAST(json_extract(cells, '$[${colIndex}]') AS REAL)) AS REAL)`;
}

/**
 * Builds a parameterised SQLite query that groups `analytics_raw_records` rows
 * by the selected X column and computes one or two Y aggregates.
 *
 * When any preprocessing config is enabled the query instead fetches raw
 * unaggregated text cells (up to 10 000 rows) so the JS pipeline can apply
 * regex extraction and formula evaluation before grouping.
 *
 * Column indices are non-negative integers bounded by the dataset header
 * count, so embedding them directly in the SQL template is safe — they are
 * never user-supplied strings.
 *
 * Results are capped at 500 groups (aggregated) or 10 000 rows (raw) to keep
 * chart rendering snappy.
 *
 * Returns `null` when X is unset or no Y series has a column selected.
 *
 * Column indices are non-negative integers bounded by the dataset header
 * count, so embedding them directly in the SQL template is safe — they are
 * never user-supplied strings.
 *
 * Results are capped at 500 groups to keep chart rendering snappy.
 */
export function buildAggregationQuery(
  datasetId: string,
  config: AxisConfig,
): QueryDescriptor | null {
  if (config.xCol === null || config.ySeries.length === 0) return null;

  const xExpr = `json_extract(cells, '$[${config.xCol}]')`;

  // Switch to the raw JS pipeline when any preprocessing config is enabled.
  const anyPreprocess =
    (config.xPreprocess?.enabled ?? false) ||
    config.ySeries.some((s) => s.preprocess?.enabled ?? false);

  if (anyPreprocess) {
    // Fetch raw text cells so the JS pipeline can apply regex + formula transforms.
    const yRawEntries = config.ySeries
      .map((s, i) =>
        s.colId !== null
          ? `  json_extract(cells, '$[${s.colId}]') AS y_raw_${i}`
          : null,
      )
      .filter((e): e is string => e !== null);

    if (yRawEntries.length === 0) return null;

    const sql = [
      'SELECT',
      `  ${xExpr} AS x_val,`,
      yRawEntries.join(',\n'),
      'FROM analytics_raw_records',
      'WHERE dataset_id = ?',
      `  AND ${xExpr} IS NOT NULL`,
      `  AND ${xExpr} != ''`,
      orderBy(xExpr),
      `LIMIT ${MAX_ROWS}`,
    ].join('\n');

    return { mode: 'raw', sql, countSql: countQuery(xExpr, '*'), limit: MAX_ROWS, params: [datasetId] };
  }

  // Standard aggregated path — let SQLite handle grouping.
  const yAggEntries = config.ySeries
    .map((s, i) =>
      s.colId !== null
        ? `  ${aggExpr(s, s.colId)} AS y_val_${i}`
        : null,
    )
    .filter((e): e is string => e !== null);

  if (yAggEntries.length === 0) return null;

  const sql = [
    'SELECT',
    `  ${xExpr} AS x_val,`,
    yAggEntries.join(',\n'),
    'FROM analytics_raw_records',
    'WHERE dataset_id = ?',
    `  AND ${xExpr} IS NOT NULL`,
    `  AND ${xExpr} != ''`,
    `GROUP BY ${xExpr}`,
    orderBy(xExpr),
    `LIMIT ${MAX_GROUPS}`,
  ].join('\n');

  const countSql = countQuery(xExpr, `DISTINCT ${xExpr}`);
  return { mode: 'aggregated', sql, countSql, limit: MAX_GROUPS, params: [datasetId] };
}

// ── Data mapping ───────────────────────────────────────────────────────────────

/**
 * Maps raw DB rows returned by `buildAggregationQuery` (aggregated mode) into
 * the unified data point format expected by recharts `ComposedChart`.
 */
export function mapToChartPoints(rows: AggRow[], config: AxisConfig): ChartPoint[] {
  return rows.map((r) => {
    const pt: ChartPoint = { x: r.x_val };
    config.ySeries.forEach((_, i) => {
      const raw = r[`y_val_${i}`];
      pt[`y_${i}`] = typeof raw === 'number' ? raw : 0;
    });
    return pt;
  });
}

// ── JS preprocessing pipeline ─────────────────────────────────────────────────

/**
 * Applies a PreprocessConfig's regex and formula to a raw string cell.
 * Returns the computed float, or `null` to signal that the row should be skipped.
 */
function transformCell(
  raw: string | null | undefined,
  preprocess: PreprocessConfig | undefined,
): number | null {
  const cell = raw ?? '';

  if (!preprocess?.enabled || !preprocess.regexPattern) {
    const n = parseFloat(cell);
    return isNaN(n) ? null : n;
  }

  let re: RegExp;
  try { re = new RegExp(preprocess.regexPattern); } catch { return null; }

  const match = re.exec(cell);
  if (!match?.groups) return null;

  const groups: Record<string, number> = {};
  for (const [k, v] of Object.entries(match.groups)) {
    const n = parseFloat(v ?? '');
    if (!isNaN(n)) groups[k] = n;
  }

  const result = evaluateSafeFormula(preprocess.formulaExpression, groups);
  return isFinite(result) ? result : null;
}

/**
 * In-memory aggregation helper — mirrors the SQL AVG / SUM / COUNT semantics.
 */
function aggregateValues(fn: AggFn, sum: number, count: number): number {
  if (count === 0) return 0;
  if (fn === 'SUM')   return sum;
  if (fn === 'COUNT') return count;
  return sum / count; // AVG
}

/**
 * Parses a date/time string using a format template and returns a sortable
 * integer (packed as YYYYMMDDHHmmSS) or `null` on any parse/validation error.
 *
 * Supported tokens (resolved longest-first so YYYY wins over YY):
 *   YYYY  4-digit year         YY   2-digit year (00-49 → 2000s, 50-99 → 1900s)
 *   MM    month 01-12          DD   day 01-31
 *   HH    hour 00-23           mm   minute 00-59    SS   second 00-59
 *
 * Literal separator characters in the format string (dots, slashes, colons
 * etc.) are escaped automatically — no manual escaping needed.
 */
function parseTimestamp(value: string, format: string): number | null {
  if (!format) return null;

  // Token → named-capture-group regex fragment (YYYY before YY avoids partial match)
  const TOKEN_MAP: ReadonlyArray<readonly [string, string]> = [
    ['YYYY', '(?<YYYY>\\d{4})'],
    ['YY',   '(?<YY>\\d{2})'],
    ['MM',   '(?<MM>\\d{1,2})'],
    ['DD',   '(?<DD>\\d{1,2})'],
    ['HH',   '(?<HH>\\d{1,2})'],
    ['mm',   '(?<mm>\\d{1,2})'],
    ['SS',   '(?<SS>\\d{1,2})'],
  ] as const;

  const TOKEN_RE = /YYYY|YY|MM|DD|HH|mm|SS/g;
  let regexStr = '';
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = TOKEN_RE.exec(format)) !== null) {
    regexStr += format.slice(cursor, m.index).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tok = m[0];
    const entry = TOKEN_MAP.find(([t]) => t === tok);
    regexStr += entry != null ? entry[1] : tok;
    cursor = TOKEN_RE.lastIndex;
  }
  regexStr += format.slice(cursor).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  let re: RegExp;
  try { re = new RegExp(`^${regexStr}$`); } catch { return null; }

  const match = re.exec(value.trim());
  if (match?.groups == null) return null;
  const g = match.groups;

  const dd = parseInt(g['DD'] ?? '1',  10);
  const mo = parseInt(g['MM'] ?? '1',  10);
  const hh = parseInt(g['HH'] ?? '0',  10);
  const mi = parseInt(g['mm'] ?? '0',  10);
  const ss = parseInt(g['SS'] ?? '0',  10);

  const rawYYYY = g['YYYY'];
  const rawYY   = g['YY'];
  let yyyy = 0;
  if (rawYYYY !== undefined) {
    yyyy = parseInt(rawYYYY, 10);
  } else if (rawYY !== undefined) {
    const y2 = parseInt(rawYY, 10);
    yyyy = y2 < 50 ? 2000 + y2 : 1900 + y2;
  }

  if (mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 59) return null;

  return yyyy * 10_000_000_000 + mo * 100_000_000 + dd * 1_000_000 + hh * 10_000 + mi * 100 + ss;
}

/**
 * Applies regex-based token extraction and formula evaluation to raw
 * un-aggregated rows, then performs in-memory grouping and aggregation to
 * produce chart points.
 *
 * Called instead of `mapToChartPoints` when any preprocessing config is active.
 *
 * @param rawRows  Un-aggregated rows from the DB (shape matches `RawRow`).
 * @param config   Active axis configuration including preprocess rules.
 * @param headers  Dataset column header labels (available for display; not
 *                 needed for index-based cell access).
 */
export function applyLocalPreprocessing(
  rawRows: RawRow[],
  config: AxisConfig,
  _headers: string[],
): ChartPoint[] {
  const sortKeyMap = new Map<string, number>();
  const xGroups = new Map<string, { sums: number[]; counts: number[] }>();

  for (const r of rawRows) {
    // --- Transform X ---
    let xKey: string;
    if (config.xPreprocess?.enabled) {
      const n = transformCell(r.x_val, config.xPreprocess);
      if (n === null) continue;
      xKey = String(n);
    } else {
      xKey = r.x_val ?? '';
      if (xKey === '') continue;
    }

    if (config.xTimestampFormat && !sortKeyMap.has(xKey)) {
      const ts = parseTimestamp(r.x_val ?? '', config.xTimestampFormat);
      if (ts !== null) sortKeyMap.set(xKey, ts);
    }

    if (!xGroups.has(xKey)) {
      xGroups.set(xKey, {
        sums: new Array<number>(config.ySeries.length).fill(0),
        counts: new Array<number>(config.ySeries.length).fill(0),
      });
    }
    const group = xGroups.get(xKey)!;

    // --- Transform each Y series ---
    config.ySeries.forEach((s, i) => {
      if (s.colId === null) return;
      const n = transformCell(r[`y_raw_${i}`], s.preprocess);
      if (n !== null) {
        group.sums[i] = (group.sums[i] ?? 0) + n;
        group.counts[i] = (group.counts[i] ?? 0) + 1;
      }
    });
  }

  const points: ChartPoint[] = Array.from(xGroups.entries()).map(([x, { sums, counts }]) => {
    const pt: ChartPoint = { x };
    config.ySeries.forEach((s, i) => {
      if (s.colId !== null) {
        pt[`y_${i}`] = aggregateValues(s.agg, sums[i] ?? 0, counts[i] ?? 0);
      }
    });
    return pt;
  });

  points.sort((a, b) => {
    if (config.xTimestampFormat) {
      const ta = sortKeyMap.get(a.x as string);
      const tb = sortKeyMap.get(b.x as string);
      if (ta !== undefined && tb !== undefined) return ta - tb;
    }
    return compareX(a.x as string, b.x as string);
  });

  return points;
}

// ── Safe formula evaluator ─────────────────────────────────────────────────────

type ArithToken =
  | { kind: 'num'; val: number }
  | { kind: 'op'; ch: '+' | '-' | '*' | '/' | '(' | ')' }
  | { kind: 'eof' };

/**
 * Converts an arithmetic string into a flat token array.
 * Returns `null` when any character is not a digit, dot, operator, paren, or
 * whitespace — this signals an invalid / injected expression to the caller.
 */
function tokenizeArith(expr: string): ArithToken[] | null {
  const out: ArithToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr.charAt(i); // charAt always returns a string, never undefined
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let raw = '';
      while (i < expr.length) {
        const c = expr.charAt(i);
        if ((c >= '0' && c <= '9') || c === '.') { raw += c; i++; } else break;
      }
      const v = Number(raw);
      if (!isFinite(v)) return null;
      out.push({ kind: 'num', val: v });
    } else if (
      ch === '+' || ch === '-' || ch === '*' || ch === '/' ||
      ch === '(' || ch === ')'
    ) {
      out.push({ kind: 'op', ch });
      i++;
    } else {
      return null; // unrecognised character — reject the expression
    }
  }
  out.push({ kind: 'eof' });
  return out;
}

/**
 * Recursive-descent parser for basic arithmetic: `+  −  *  /  ( )  unary −`
 *
 * Operator precedence (standard):
 *   lowest  → addition / subtraction      (expr)
 *   higher  → multiplication / division   (term)
 *   highest → unary sign, parens, literal (factor)
 *
 * Never calls `eval`, `Function`, or any dynamic code execution path.
 * Division by zero safely yields 0 instead of throwing.
 * Throws `Error` on malformed input so the caller can return 0.
 */
class ArithParser {
  private pos = 0;
  constructor(private readonly toks: ArithToken[]) {}

  /** Returns the token at the current position, throwing on out-of-bounds. */
  private current(): ArithToken {
    const t = this.toks[this.pos];
    if (t === undefined) throw new Error(tr('Unexpected end of token stream'));
    return t;
  }

  parse(): number {
    const v = this.expr();
    if (this.current().kind !== 'eof') throw new Error(tr('Unexpected token after expression'));
    return v;
  }

  // addition / subtraction — left-associative, lowest precedence
  private expr(): number {
    let v = this.term();
    for (;;) {
      const t = this.current();
      if (t.kind === 'op' && (t.ch === '+' || t.ch === '-')) {
        this.pos++;
        const r = this.term();
        v = t.ch === '+' ? v + r : v - r;
      } else break;
    }
    return v;
  }

  // multiplication / division — left-associative, higher precedence
  private term(): number {
    let v = this.factor();
    for (;;) {
      const t = this.current();
      if (t.kind === 'op' && (t.ch === '*' || t.ch === '/')) {
        this.pos++;
        const r = this.factor();
        v = t.ch === '*' ? v * r : r === 0 ? 0 : v / r;
      } else break;
    }
    return v;
  }

  // unary sign, parenthesised sub-expression, numeric literal
  private factor(): number {
    const t = this.current();
    if (t.kind === 'op' && t.ch === '-') { this.pos++; return -this.factor(); }
    if (t.kind === 'op' && t.ch === '+') { this.pos++; return  this.factor(); }
    if (t.kind === 'op' && t.ch === '(') {
      this.pos++;
      const v = this.expr();
      const close = this.current();
      this.pos++;
      if (close.kind !== 'op' || close.ch !== ')') throw new Error(tr('Expected closing )'));
      return v;
    }
    if (t.kind === 'num') { this.pos++; return t.val; }
    throw new Error(tr('Unexpected token in factor'));
  }
}

/**
 * Evaluates a simple arithmetic formula string with named token substitution.
 *
 * Steps:
 *  1. Token names are substituted with their concrete float values (longest
 *     name first to prevent partial clobbering, e.g. "minutes" before "min").
 *  2. After substitution the expression must consist solely of digits, dots,
 *     arithmetic operators, parentheses, and whitespace — any remaining letter
 *     or foreign character returns 0 immediately (injection guard).
 *  3. The numeric expression is parsed by `ArithParser`, a hand-written
 *     recursive-descent parser. No `eval` or `Function` constructor is used.
 *  4. Non-finite results (Infinity, NaN) are clamped to 0.
 *
 * Returns `0` on any parse error, invalid character, or division by zero.
 *
 * @example
 *   evaluateSafeFormula("h + (m / 60)", { h: 1, m: 30 }) // → 1.5
 */
export function evaluateSafeFormula(
  formula: string,
  tokens: Record<string, number>,
): number {
  if (!formula.trim()) return 0;

  // Substitute named tokens longest-first to avoid partial replacements.
  let expr = formula;
  const keys = Object.keys(tokens).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    expr = expr.replace(new RegExp(`\\b${escaped}\\b`, 'g'), String(tokens[key]));
  }

  // Injection guard: after substitution only arithmetic primitives may remain.
  if (/[^0-9.\s+\-*/()]/.test(expr)) return 0;

  const toks = tokenizeArith(expr);
  if (!toks || toks.length <= 1) return 0; // empty or tokenizer rejected input

  try {
    const result = new ArithParser(toks).parse();
    return isFinite(result) ? result : 0;
  } catch {
    return 0;
  }
}
