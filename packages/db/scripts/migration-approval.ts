// docs/07 §4: a migration statement that removes something, or tightens it under the release before, says why it's safe:
//   -- migration-approved: <reason>
// One annotation covers its file. Checked by migration-approval.spec.ts over every migration, so CI refuses one without it.

/** A reason, not a placeholder. */
const MIN_REASON = 20;
const APPROVAL = /^[ \t]*--[ \t]*migration-approved:[ \t]*(.+)$/im;

/**
 * The SQL that runs, as statements: comments, quoted text and quoted names removed, and the body of a function dropped
 * (it runs later, not in the migration). A `DO` block's body runs now, so it's read too.
 */
export function statements(sql: string): string[] {
  let out = '';
  let start = 0; // where the statement being read starts in `out`
  for (let i = 0; i < sql.length; ) {
    const rest = sql.slice(i, i + 2);
    const tag = sql[i] === '$' ? /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i, i + 70))?.[0] : undefined;
    let end: number;
    if (rest === '--') end = sql.indexOf('\n', i);
    else if (rest === '/*') end = after(sql, '*/', i + 2);
    else if (sql[i] === "'" || sql[i] === '"') end = after(sql, sql[i] ?? '', i + 1);
    else if (tag) {
      end = after(sql, tag, i + tag.length);
      const runsNow = /^\s*DO\b/i.test(out.slice(start));
      if (runsNow) {
        out += `;${statements(sql.slice(i + tag.length, end - tag.length)).join(';')};`;
        start = out.length;
      }
    } else {
      out += sql[i] ?? '';
      i += 1;
      if (out.endsWith(';')) start = out.length;
      continue;
    }
    out += ' x '; // a name or a value was here
    i = end < 0 ? sql.length : end;
    if (rest === '--' || rest === '/*') out = out.slice(0, -3) + ' ';
  }
  return out
    .split(';')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}
const after = (s: string, what: string, from: number): number => {
  const at = s.indexOf(what, from);
  return at < 0 ? s.length : at + what.length;
};

/** Whether a statement removes something, rewrites a column's type, renames, empties a table or refuses nulls. */
export function isDestructive(statement: string): boolean {
  // Letting a column be null takes nothing away, and a temporary table gone at the commit was the migration's own.
  const s = statement.replace(/\b(DROP NOT NULL|ON COMMIT DROP)\b/gi, '');
  return /\bDROP\b/i.test(s) || /\bSET NOT NULL\b/i.test(s) || /\bALTER\b.*\bRENAME\b/i.test(s) || /\bALTER (COLUMN )?\w+ (SET DATA )?TYPE\b/i.test(s) || /(^|\b(BEGIN|THEN|ELSE|LOOP) )TRUNCATE\b/i.test(s);
}

/** The destructive statements of a migration that has no approval; empty when it has one, or needs none. */
export function unapproved(sql: string): string[] {
  const reason = APPROVAL.exec(sql)?.[1]?.trim() ?? '';
  return reason.length >= MIN_REASON ? [] : statements(sql).filter(isDestructive);
}
