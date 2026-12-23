// Spec 0049 Q5: the institution's own sessions where it has them. Names written before S6 stay names; the screens offer the
// institution's sessions first, then the guessed ones around today it doesn't have (sessions before it joined), and
// "current" is the active session, the September guess only when there's none.

/** What a screen is told about the institution's sessions: their names (scheduled and after) and the active one's. */
export interface InstitutionSessions {
  readonly names: readonly string[];
  readonly active: string | null;
}
export const NO_SESSIONS: InstitutionSessions = Object.freeze({ names: [], active: null });

/** The institution's sessions in order, then the guessed ones it doesn't have, in order: what a session list offers. */
export function sessionsOffered(own: InstitutionSessions, guessed: readonly string[]): string[] {
  const mine = [...own.names].sort();
  return [...mine, ...guessed.filter((s) => !mine.includes(s))];
}

/** "Current": the active session, or the guess when the institution has none. */
export const currentSession = (own: InstitutionSessions, guess: string): string => own.active ?? guess;
