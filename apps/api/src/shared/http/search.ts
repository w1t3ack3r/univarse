/** Prisma's `contains` passes `%` and `_` through as wildcards: a search for a percent sign means a percent sign. */
export const literal = (q: string): string => q.replace(/[\\%_]/g, (c) => `\\${c}`);
