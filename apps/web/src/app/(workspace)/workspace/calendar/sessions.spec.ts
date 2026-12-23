import { describe, expect, it } from 'vitest';
import { currentSession, NO_SESSIONS, sessionsOffered } from './sessions';

describe('the institution’s sessions first (spec 0049 Q5)', () => {
  const own = { names: ['2026/2027', '2025/2026'], active: '2025/2026' };
  it('offers its own sessions in order, then the guessed ones it doesn’t have', () => {
    expect(sessionsOffered(own, ['2024/2025', '2025/2026', '2026/2027', '2027/2028'])).toEqual(['2025/2026', '2026/2027', '2024/2025', '2027/2028']);
    expect(sessionsOffered(NO_SESSIONS, ['2024/2025', '2025/2026'])).toEqual(['2024/2025', '2025/2026']);
  });
  it('takes the active session as current, and the guess only without one', () => {
    expect(currentSession(own, '2026/2027')).toBe('2025/2026');
    expect(currentSession(NO_SESSIONS, '2026/2027')).toBe('2026/2027');
    expect(currentSession({ names: ['2026/2027'], active: null }, '2025/2026')).toBe('2025/2026');
  });
});
