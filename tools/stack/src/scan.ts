// Spec 0045: `pnpm stack:scan up|down|status`, the stack's ClamAV started for uploads and stopped after (spec 0019
// D10: it is a compose profile, `scan`, which the deploy never starts, so the long-running services stay within the
// 4 GB budget). `up` starts only ClamAV, with the deployed images (the compose file needs them all named) and
// `--no-deps`, so no other service is recreated; `down` stops only ClamAV; `status` reads its container. Without it
// running, an upload on the stack is tried four times and then fails closed as SCAN_FAILED (spec 0010 FU3).
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { COMPOSE_FILE, PROJECT, ROLE_VARS, STACK_DIR } from './config.js';
import { docker } from './docker.js';
import { deployedImages } from './ledger/job.js';

export const SCAN_USAGE = 'usage: pnpm stack:scan up|down|status';
export type ScanCommand = 'up' | 'down' | 'status';

/** ClamAV loads its signatures before it answers; on this machine its first start has taken several minutes. */
export const UP_WAIT_S = 900;
export const CLAMAV = `${PROJECT}-clamav-1`;
const API = `${PROJECT}-api-1`;

/** A container's state as `docker inspect` gives it, or null when there is no such container. */
export interface ContainerState {
  readonly status: string;
  /** `healthy`, `starting`, `unhealthy`, or null for a container with no health check. */
  readonly health: string | null;
}

export interface ScanDeps {
  /** The deployed images' compose variables; throws when nothing is deployed. */
  images(): Readonly<Record<string, string>>;
  compose(args: readonly string[], images: Readonly<Record<string, string>>): { status: number };
  inspect(container: string): ContainerState | null;
}

export function parseScanArgs(argv: readonly string[]): ScanCommand {
  const [command, ...rest] = argv;
  if ((command === 'up' || command === 'down' || command === 'status') && rest.length === 0) return command;
  throw new Error(SCAN_USAGE);
}

/** The compose file names every UniVarse image; stopping uses none of them (as `stack:down`). */
const PLACEHOLDERS: Readonly<Record<string, string>> = Object.fromEntries(Object.values(ROLE_VARS).map((v) => [v, 'none']));

const describe = (s: ContainerState | null): { healthy: boolean; line: string } => {
  if (!s || s.status !== 'running') return { healthy: false, line: 'ClamAV is not running: uploads on the stack wait, then fail closed. Start it with `pnpm stack:scan up`.' };
  if (s.health === 'healthy') return { healthy: true, line: 'ClamAV is running and healthy: uploads on the stack are scanned. Stop it after with `pnpm stack:scan down`.' };
  if (s.health === 'starting') return { healthy: false, line: 'ClamAV is starting: it is loading its signatures. Check again in a minute.' };
  return { healthy: false, line: `ClamAV is running but ${s.health ?? 'has no health check'}: see \`docker logs ${CLAMAV}\`, then \`pnpm stack:scan down\` and \`up\`.` };
};

export function scan(deps: ScanDeps, command: ScanCommand): { ok: boolean; lines: string[] } {
  if (command === 'status') {
    const d = describe(deps.inspect(CLAMAV));
    return { ok: d.healthy, lines: [d.line] };
  }
  if (command === 'down') {
    if (deps.inspect(CLAMAV)?.status !== 'running') return { ok: true, lines: ['ClamAV was not running; nothing to stop.'] };
    if (deps.compose(['--profile', 'scan', 'stop', 'clamav'], PLACEHOLDERS).status !== 0) return { ok: false, lines: [`ClamAV did not stop: see \`docker ps\`. Run \`pnpm stack:scan down\` again.`] };
    return { ok: true, lines: ['ClamAV is stopped. Uploads on the stack wait, then fail closed, until `pnpm stack:scan up`.'] };
  }
  // up: only beside a running stack, whose worker is the one that scans.
  if (deps.inspect(API)?.status !== 'running') return { ok: false, lines: ['The stack is not running: deploy it first (`pnpm stack:deploy releases/<record>.json`). Nothing was started.'] };
  const images = deps.images();
  const already = deps.inspect(CLAMAV);
  if (already?.status === 'running' && already.health === 'healthy') return { ok: true, lines: ['ClamAV was already running and healthy; nothing changed.'] };
  const r = deps.compose(['--profile', 'scan', 'up', '-d', '--no-deps', '--wait', '--wait-timeout', String(UP_WAIT_S), 'clamav'], images);
  if (r.status !== 0) return { ok: false, lines: [`ClamAV did not become healthy within ${String(UP_WAIT_S / 60)} minutes: see \`docker logs ${CLAMAV}\`. Running \`pnpm stack:scan up\` again is safe.`] };
  return { ok: true, lines: ['ClamAV is up and healthy: uploads on the stack are scanned now. Stop it after with `pnpm stack:scan down` (spec 0019 D10).'] };
}

function compose(args: readonly string[], images: Readonly<Record<string, string>>): { status: number } {
  const r = spawnSync('docker', ['compose', '-p', PROJECT, '-f', COMPOSE_FILE, ...args], {
    stdio: 'inherit',
    env: { ...process.env, MSYS_NO_PATHCONV: '1', UNIVARSE_STACK_DIR: STACK_DIR, ...images },
  });
  return { status: r.status ?? 1 };
}

function inspect(container: string): ContainerState | null {
  const r = docker(['inspect', '-f', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', container], { allowFail: true });
  if (r.status !== 0) return null;
  const [status = '', health] = r.stdout.trim().split(/\s+/);
  return { status, health: health || null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const command = parseScanArgs(process.argv.slice(2));
    const r = scan({ images: () => deployedImages(), compose, inspect }, command);
    for (const l of r.lines) (r.ok ? console.log : console.error)(`[stack:scan] ${l}`);
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error(`[stack:scan] ${(e as Error).message}`);
    process.exit(1);
  }
}
