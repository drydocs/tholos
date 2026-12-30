export interface LimitOptions {
  /** Free questions for one visitor in 24 hours. */
  perVisitor: number;
  /** Free questions for everyone together in 24 hours. */
  total: number;
  /** Who is asking, from something the host sets and a caller can't choose. */
  visitor: (request: Request) => string | null;
  /** Unix milliseconds. Replaced in tests. */
  now?: () => number;
}

const DAY = 24 * 3600 * 1000;

/** Counts free questions in memory. A host that runs several copies counts in
 * each one, and a restart starts again, so also set a spending limit on the
 * Claude key itself. */
export function createLimit(options: LimitOptions): (request: Request) => boolean {
  const now = options.now ?? Date.now;
  let started = now();
  let used = 0;
  let visitors = new Map<string, number>();
  return (request) => {
    if (now() - started >= DAY) {
      started = now();
      used = 0;
      visitors = new Map();
    }
    const visitor = options.visitor(request);
    if (!visitor) return false;
    const asked = visitors.get(visitor) ?? 0;
    if (used >= options.total || asked >= options.perVisitor) return false;
    used++;
    visitors.set(visitor, asked + 1);
    return true;
  };
}
