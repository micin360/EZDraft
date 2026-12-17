/**
 * Prints a free port for the dev server of this working copy (EZDRAFT_DEV_PORT, vite.config.ts), so
 * several worktrees never fight over one port. Stable per folder (a hash of its path, 5100–5999); when
 * that port is taken, the next free one.
 *
 *   node scripts/devport.mjs          -> e.g. 5437
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';

/** Free on a host: 'yes', 'no', or 'n/a' (no such address here, e.g. no IPv6). */
const freeOn = (port, host) =>
  new Promise((resolve) => {
    const s = createServer();
    s.once('error', (e) => resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT' ? 'n/a' : 'no'));
    s.listen({ port, host }, () => s.close(() => resolve('yes')));
  });
// Vite's "localhost" may be IPv4 or IPv6: free on both.
const free = async (port) => (await freeOn(port, '127.0.0.1')) === 'yes' && (await freeOn(port, '::1')) !== 'no';

const start = 5100 + (createHash('sha256').update(process.cwd().toLowerCase()).digest().readUInt16BE(0) % 900);
for (let i = 0; i < 900; i++) {
  const port = 5100 + ((start - 5100 + i) % 900);
  if (await free(port)) {
    console.log(port);
    process.exit(0);
  }
}
console.error('No free port between 5100 and 5999.');
process.exit(1);
