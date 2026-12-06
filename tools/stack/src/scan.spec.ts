import { describe, expect, it } from 'vitest';
import { CLAMAV, parseScanArgs, scan, UP_WAIT_S, type ContainerState, type ScanDeps } from './scan.js';

const IMAGES = { UNIVARSE_API_IMAGE: 'localhost:5000/univarse-api@sha256:aa' };
const running = (health: string | null = 'healthy'): ContainerState => ({ status: 'running', health });

function deps(states: Record<string, ContainerState | null>, composeStatus = 0) {
  const calls: { args: readonly string[]; images: Readonly<Record<string, string>> }[] = [];
  const d: ScanDeps = {
    images: () => IMAGES,
    compose: (args, images) => (calls.push({ args, images }), { status: composeStatus }),
    inspect: (c) => states[c] ?? null,
  };
  return { d, calls };
}
const API = 'univarse-stack-api-1';

describe('pnpm stack:scan (spec 0045)', () => {
  it('takes exactly up, down or status', () => {
    expect(parseScanArgs(['up'])).toBe('up');
    expect(parseScanArgs(['down'])).toBe('down');
    expect(parseScanArgs(['status'])).toBe('status');
    for (const bad of [[], ['start'], ['up', '--all'], ['UP']]) expect(() => parseScanArgs(bad)).toThrow(/usage: pnpm stack:scan up\|down\|status/);
  });

  it('up starts only ClamAV, with the deployed images, no dependencies, and waits for its health', () => {
    const { d, calls } = deps({ [API]: running(null) });
    const r = scan(d, 'up');
    expect(r.ok).toBe(true);
    expect(calls).toEqual([{ args: ['--profile', 'scan', 'up', '-d', '--no-deps', '--wait', '--wait-timeout', String(UP_WAIT_S), 'clamav'], images: IMAGES }]);
    expect(r.lines[0]).toMatch(/up and healthy.*pnpm stack:scan down/);
  });

  it('up refuses beside a stack that is not running, and starts nothing', () => {
    for (const api of [null, { status: 'exited', health: null }]) {
      const { d, calls } = deps({ [API]: api });
      const r = scan(d, 'up');
      expect(r.ok).toBe(false);
      expect(r.lines[0]).toMatch(/stack is not running.*Nothing was started/);
      expect(calls).toEqual([]);
    }
  });

  it('up with nothing deployed says so (the deploy state is read only then)', () => {
    const { d } = deps({ [API]: running(null) });
    expect(() => scan({ ...d, images: () => { throw new Error('nothing is deployed'); } }, 'up')).toThrow(/nothing is deployed/);
  });

  it('up leaves a healthy ClamAV alone, and fails plainly when it never becomes healthy', () => {
    const healthy = deps({ [API]: running(null), [CLAMAV]: running() });
    expect(scan(healthy.d, 'up')).toEqual({ ok: true, lines: ['ClamAV was already running and healthy; nothing changed.'] });
    expect(healthy.calls).toEqual([]);
    const late = deps({ [API]: running(null) }, 1);
    const r = scan(late.d, 'up');
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toMatch(/did not become healthy within 15 minutes.*docker logs univarse-stack-clamav-1/);
  });

  it('down stops only ClamAV, needing no deployed image, and is quiet when it was not running', () => {
    const { d, calls } = deps({ [CLAMAV]: running() });
    expect(scan({ ...d, images: () => { throw new Error('not read'); } }, 'down').ok).toBe(true);
    expect(calls.map((c) => c.args)).toEqual([['--profile', 'scan', 'stop', 'clamav']]);
    expect(Object.values(calls[0]?.images ?? {})).toEqual(Array(5).fill('none'));
    const idle = deps({});
    expect(scan(idle.d, 'down')).toEqual({ ok: true, lines: ['ClamAV was not running; nothing to stop.'] });
    expect(idle.calls).toEqual([]);
    expect(scan(deps({ [CLAMAV]: running() }, 1).d, 'down').ok).toBe(false);
  });

  it('status: healthy is the only success, and each other state says what to do', () => {
    expect(scan(deps({ [CLAMAV]: running() }).d, 'status')).toEqual({ ok: true, lines: [expect.stringMatching(/running and healthy/)] });
    expect(scan(deps({}).d, 'status')).toEqual({ ok: false, lines: [expect.stringMatching(/not running.*fail closed.*pnpm stack:scan up/)] });
    expect(scan(deps({ [CLAMAV]: { status: 'exited', health: 'unhealthy' } }).d, 'status').lines[0]).toMatch(/not running/);
    expect(scan(deps({ [CLAMAV]: running('starting') }).d, 'status')).toEqual({ ok: false, lines: [expect.stringMatching(/starting: it is loading its signatures/)] });
    expect(scan(deps({ [CLAMAV]: running('unhealthy') }).d, 'status').lines[0]).toMatch(/running but unhealthy: see `docker logs univarse-stack-clamav-1`/);
  });
});
