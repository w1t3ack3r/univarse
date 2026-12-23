// Spec 0049 Q5: the institution's sessions, read on the server for a page that offers sessions. Drafts are left out (they're
// not yet anyone's to choose); without the calendar's answer, the page falls back to the guess.
import { serverGet } from '@/lib/server-api';
import { NO_SESSIONS, type InstitutionSessions } from './sessions';

export async function institutionSessions(): Promise<InstitutionSessions> {
  const r = await serverGet((api) => api.GET('/api/v1/calendar/sessions'));
  if (r.status !== 200 || !r.data) return NO_SESSIONS;
  const shown = r.data.data.filter((s) => s.status !== 'DRAFT');
  return { names: shown.map((s) => s.name), active: shown.find((s) => s.status === 'ACTIVE')?.name ?? null };
}
