import { randomBytes } from 'node:crypto';

export const TICKET_TTL = 5 * 60 * 1000;

// The UI server is a single process per LazyCat instance. A restart requires a new login.
export class Tickets {
  #records = new Map();
  constructor(now = Date.now) { this.now = now; }

  issue(phase, value) {
    const now = this.now();
    for (const [key, record] of this.#records) {
      if (record.until > now) break;
      this.#records.delete(key);
    }
    if (this.#records.size >= 2048) throw new Error('Too many pending sign-ins');
    const key = randomBytes(32).toString('base64url');
    this.#records.set(key, { phase, value, until: now + TICKET_TTL });
    return key;
  }

  read(phase, key) {
    const record = this.#records.get(key);
    if (record?.phase === phase && record.until > this.now()) return record.value;
  }

  take(phase, key) {
    const value = this.read(phase, key);
    if (value !== undefined) this.#records.delete(key);
    return value;
  }
}
