// Spec 0013 CS7 / ADR-029: the exception file and the "no ignore-unfixed" policy, checked before any scan.
//   node tools/images/exceptions.mjs [--today YYYY-MM-DD] [--root DIR]
// --root checks another tree laid out like the repository (the CS13 gate proofs use fixture trees).
// Fails when: an entry lacks id, purls/paths, statement (evidence), owner or expired_at; an expiry is past or
// more than 30 days ahead; or `ignore-unfixed` appears in the workflows or the Trivy config. Prints every
// active exception, because an active exception means the zero-findings exit can't be claimed.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import yaml from 'js-yaml';

const MAX_DAYS = 30;
const rootArg = process.argv.indexOf('--root');
const repo = rootArg >= 0 ? pathToFileURL(`${resolve(process.argv[rootArg + 1])}/`) : new URL('../../', import.meta.url);
const todayArg = process.argv.indexOf('--today');
const today = todayArg >= 0 ? process.argv[todayArg + 1] : new Date().toISOString().slice(0, 10);

/** The file's three lists. */
const SECTIONS = ['vulnerabilities', 'secrets', 'misconfigurations'];
const isMap = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The exception file, read by a YAML parser as Trivy reads it, so the gate and the scanner can't see two different files.
 * Dates stay text (the JSON schema has none). Anything that isn't the three lists of maps is refused, never skipped.
 */
export function parseExceptions(text) {
  const doc = yaml.load(text, { schema: yaml.JSON_SCHEMA }) ?? {};
  if (!isMap(doc)) throw new Error('the exception file is not a map of lists');
  const out = { vulnerabilities: [], secrets: [], misconfigurations: [] };
  for (const [section, list] of Object.entries(doc)) {
    if (!SECTIONS.includes(section)) throw new Error(`unknown section "${section}"`);
    if (list !== null && !Array.isArray(list)) throw new Error(`"${section}" is not a list`);
    for (const e of list ?? []) {
      if (!isMap(e)) throw new Error(`"${section}" has an entry that is not a map`);
      out[section].push(e);
    }
  }
  return out;
}

/** Problems with the exception entries, given today's date (YYYY-MM-DD). */
export function exceptionProblems(parsed, todayIso) {
  const problems = [];
  const t = Date.parse(`${todayIso}T00:00:00Z`);
  for (const [section, list] of Object.entries(parsed)) {
    list.forEach((e, i) => {
      const where = `${section}[${i}] ${e.id ?? '(no id)'}`;
      for (const k of ['id', 'statement', 'owner', 'expired_at']) if (!e[k] || (Array.isArray(e[k]) && e[k].length === 0)) problems.push(`${where}: missing ${k}`);
      const scope = section === 'vulnerabilities' ? 'purls' : 'paths';
      if (!Array.isArray(e[scope]) || e[scope].length === 0) problems.push(`${where}: missing ${scope} (an exception names the exact ${section === 'vulnerabilities' ? 'package' : 'path'})`);
      if (e.expired_at) {
        const exp = Date.parse(`${e.expired_at}T00:00:00Z`);
        if (Number.isNaN(exp)) problems.push(`${where}: expired_at "${e.expired_at}" is not YYYY-MM-DD`);
        else if (exp < t) problems.push(`${where}: expired on ${e.expired_at}`);
        else if (exp - t > MAX_DAYS * 86_400_000) problems.push(`${where}: expires ${e.expired_at}, more than ${MAX_DAYS} days ahead`);
      }
    });
  }
  return problems;
}

/**
 * Whether an active exception covers a Trivy finding: the same id, for one of the exact packages it names (the purls
 * Trivy matches with --ignorefile). The gate proofs use it to see what the gate counts.
 */
export function isExcepted(finding, vulnerabilities) {
  const purl = finding.PkgIdentifier?.PURL;
  return Boolean(purl) && vulnerabilities.some((e) => e.id === finding.VulnerabilityID && Array.isArray(e.purls) && e.purls.includes(purl));
}

/** Files that must never ask Trivy to ignore unfixed findings. */
export function ignoreUnfixedProblems(files) {
  return files.filter(({ text }) => /ignore[-_]unfixed/i.test(text.replace(/^\s*#.*$/gm, ''))).map(({ path }) => `${path}: uses ignore-unfixed (ADR-029: unfixed HIGH/CRITICAL findings block too)`);
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}` || process.argv[1]?.endsWith('exceptions.mjs')) {
  const parsed = parseExceptions(readFileSync(new URL('.trivyignore.yaml', repo), 'utf8'));
  const workflowDir = new URL('.github/workflows/', repo);
  const files = [
    ...readdirSync(workflowDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => ({ path: `.github/workflows/${f}`, text: readFileSync(new URL(f, workflowDir), 'utf8') })),
    { path: '.trivyignore.yaml', text: readFileSync(new URL('.trivyignore.yaml', repo), 'utf8') },
    { path: 'tools/images/trivy-secret.yaml', text: readFileSync(new URL('tools/images/trivy-secret.yaml', repo), 'utf8') },
  ];
  const problems = [...exceptionProblems(parsed, today), ...ignoreUnfixedProblems(files)];
  const active = Object.entries(parsed).flatMap(([s, l]) => l.map((e) => `${s}: ${e.id} (${(e.purls ?? e.paths ?? []).join(', ')}) owner ${e.owner}, expires ${e.expired_at}`));
  console.log(active.length === 0 ? '[exceptions] none active: zero-findings can be claimed if the gates pass' : `[exceptions] ${active.length} ACTIVE — zero-findings can NOT be claimed:\n  ${active.join('\n  ')}`);
  if (problems.length > 0) {
    for (const p of problems) console.error(`[exceptions] FAIL ${p}`);
    process.exit(1);
  }
  console.log('[exceptions] PASS: every entry complete and in date; no ignore-unfixed anywhere');
}
