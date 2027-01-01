// Spec 0019: the stack's fixed facts. Trusted code: the deploy and the static checks read these, never a record.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** D9: every generated secret, key, certificate and env file lives here, owner-only, outside the repository. */
export const STACK_DIR = process.env.UNIVARSE_STACK_DIR ?? join(homedir(), '.univarse', 'stack');
/** D6: the stack's own hostnames, so its HSTS never touches the development names. */
export const STACK_DOMAIN = 'stack.univarse.localhost';
/** The repository root: scripts run from tools/stack (pnpm --filter), so every path is anchored here. */
export const REPO = fileURLToPath(new URL('../../../', import.meta.url));
export const COMPOSE_FILE = join(REPO, 'infra', 'stack', 'compose.yml');
export const RELEASES = join(REPO, 'releases');
export const PROJECT = 'univarse-stack';

/**
 * D8: third-party images, pinned by digest (the deploy scans and reports them; ADR-029 D4 governs only the images
 * UniVarse builds). Versions are the tags each digest was resolved from on 2026-10-19; postgres moved from 18.6 to 18.7
 * on 2027-01-01.
 */
export const THIRD_PARTY = Object.freeze({
  postgres: 'postgres:18@sha256:6ffe8a1f493d046f17c6ba72238347d9b9c63bf90d1dd385ecee394942eaf8bc',
  valkey: 'valkey/valkey:8-alpine@sha256:081c2f5cb575efc901aa80ff9cdbd1ec6a301682fd35e1ebb4b0990a4a4a8507',
  seaweedfs: 'chrislusf/seaweedfs:4.48@sha256:4e61d15fd35994cb1e43e1e553dff106794841fd9a99ade2fc8c8bfce4d7872d',
  mailpit: 'axllent/mailpit:v1.32.0@sha256:0790692be935ea4420d085694f7985b1f692ca6a8771ab0e0bd8ba75ac180498',
  vault: 'hashicorp/vault:2.1.1@sha256:47f14a6acb98f48d798a07df7c83f23a6e636e1cf724c5f8ff165cb32667a1e2',
  clamav: 'clamav/clamav:stable@sha256:ebec5bc138401b36ae987caa1a3fa3c3b2a21ed3d51f0bfa5852825e663e67b0',
  caddy: 'caddy:2.11.7@sha256:685ae3d7c34d9b5f8caeddc5d14051db7bbd88ff1f5a2fa0c16bd8ca328fb7af',
});

/**
 * B4: the E2E tunnel's forwarder (resolved from alpine/socat:1.8.1.3 on 2026-10-21; 0 HIGH/CRITICAL then), scanned
 * with the others (D8). 1.8.0.3 was refused: CVE-2026-56123, a CRITICAL heap overflow in socat itself, the process that
 * listens. Not a compose service: it exists only while `stack:e2e` or `stack:isolation` holds the tunnel.
 */
export const TUNNEL_IMAGE = 'alpine/socat:1.8.1.3@sha256:22d77becaeeea8ef56b8c4bb2312323acafe85354be6a85714ff5050e3537842';
/** B4: where the tunnel publishes PgBouncer, on 127.0.0.1 only, during a test run only. */
export const TUNNEL_PORT = 16432;

/** The compose variables the verified record fills, per release role (LS2: the compose file names no UniVarse image). */
export const ROLE_VARS = Object.freeze({
  api: 'UNIVARSE_API_IMAGE',
  web: 'UNIVARSE_WEB_IMAGE',
  migrate: 'UNIVARSE_MIGRATE_IMAGE',
  pgbouncer: 'UNIVARSE_PGBOUNCER_IMAGE',
  console: 'UNIVARSE_CONSOLE_IMAGE',
});
export type Role = keyof typeof ROLE_VARS;

/**
 * The `app` network's fixed address plan. The API trusts forwarding headers only from these two (docs/08 §3.4):
 * Caddy, and the web app, whose server components call the API with the user's Host as X-Forwarded-Host
 * (apps/web/src/lib/server-api.ts), as the dev edge and web do on 127.0.0.1.
 */
export const APP_SUBNET = '172.31.219.0/24';
/** Where Docker gives every other container its address: the top half, so it never reaches a fixed one below. */
export const APP_DYNAMIC_RANGE = '172.31.219.128/25';
export const CADDY_IP = '172.31.219.10';
export const WEB_IP = '172.31.219.11';

/**
 * Spec 0027 P4: the `edge` network's fixed address plan. Docker publishes Caddy's ports on 127.0.0.1, and a browser on
 * this machine reaches Caddy from the network's gateway (measured on the owner's machine: the gateway, never
 * 127.0.0.1). So the console's allowlist is that one address, at the edge and in the platform API; a container joined
 * to `edge` gets an address of its own and is refused.
 */
export const EDGE_SUBNET = '172.31.218.0/24';
export const EDGE_GATEWAY = '172.31.218.1';
/** The console's host on the stack (P2). */
export const CONSOLE_HOST = `console.${STACK_DOMAIN}`;

/**
 * D10: the sum of the long-running containers' memory limits, without ClamAV (a profile), must stay within this.
 * Spec 0027 P8: 3584 plus the platform API's and the console's limits, 256 MiB each, set from the owner's deploy's
 * measurement (2026-11-02: at most 73 and 60 MiB under load).
 */
export const MEMORY_BUDGET_MB = 4096;

const DIGEST_REF = /^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$/;
/** LS2: an image reference the stack may run: a repository pinned by digest (a tag alone never). */
export const isDigestRef = (ref: string): boolean => DIGEST_REF.test(ref);
