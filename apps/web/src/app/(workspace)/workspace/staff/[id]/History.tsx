import { AlertCircle, Card, History as HistoryIcon } from '@univarse/ui';
import { day, instant, type StaffHistory } from '../words';

const FIELD_WORDS: Record<string, string> = {
  title: 'Title',
  surname: 'Surname',
  first_name: 'First name',
  other_names: 'Other names',
  category: 'Category',
  cadre: 'Cadre',
  rank: 'Rank',
  grade: 'Grade',
  employment_type: 'Employment',
  status: 'Status',
  staff_number: 'Staff number',
};

/**
 * Q6, Q7, Q13: a manager's view of the history: every change with the day it took effect and when it was recorded, the
 * units over time, the account's holds, and, for a change recorded after it took effect, the person's audited actions in
 * between (an integrity signal, for people to review; nothing is undone).
 */
export function History({ history, names }: { history: StaffHistory; names: ReadonlyMap<string, string> }) {
  // A catalogue field's values are entry ids: shown by name (an archived entry keeps its name).
  const value = (v: string | null) => (v === null ? 'not set' : (names.get(v) ?? v));
  const changes = [...history.changes].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
  return (
    <Card className="person__section">
      <details className="disclosure person__history">
        <summary>
          <HistoryIcon size={20} />
          <span className="section-title">History</span>
        </summary>
        {history.integritySignals.length ? (
          <div className="signals">
            {history.integritySignals.map((s) => (
              <div key={`${s.effectiveOn}${s.recordedAt}`} className="uv-notice uv-notice--info signals__item">
                <AlertCircle size={18} />
                <div>
                  <p className="signals__title">
                    A change effective {day(s.effectiveOn)} was recorded on {instant(s.recordedAt)}. Their actions in between, for review:
                  </p>
                  <ul className="signals__list">
                    {s.actions.map((a) => (
                      <li key={`${a.action}${a.occurredAt}`}>
                        {a.action} · {instant(a.occurredAt)}
                      </li>
                    ))}
                    {s.actions.length === 0 ? <li>None.</li> : null}
                  </ul>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        <h3 className="history__heading">Changes</h3>
        <ol className="history__list">
          {changes.map((c) => (
            <li key={c.id} className="history__row">
              <span className="history__when">From {day(c.effectiveOn)}</span>
              <span className="history__what">
                {FIELD_WORDS[c.field] ?? c.field}: {value(c.before)} → {value(c.after)}
              </span>
              <span className="history__meta">Recorded {instant(c.recordedAt)}</span>
              {c.reason ? <span className="history__why">“{c.reason}”</span> : null}
            </li>
          ))}
          {changes.length === 0 ? <li className="history__row">No changes since the record was made.</li> : null}
        </ol>
        <h3 className="history__heading">Units</h3>
        <ol className="history__list">
          {history.units.map((u) => (
            <li key={u.id} className="history__row">
              <span className="history__when">
                {day(u.startsOn)}
                {u.endsOn ? ` to ${day(u.endsOn)}` : ', current'}
              </span>
              <span className="history__what">
                {u.unit.name} ({u.primary ? 'primary' : 'joint'})
              </span>
              {u.reason ? <span className="history__why">“{u.reason}”</span> : null}
              {u.endReason ? <span className="history__why">Ended: “{u.endReason}”</span> : null}
            </li>
          ))}
        </ol>
        {history.holds.length ? (
          <>
            <h3 className="history__heading">Account holds</h3>
            <ol className="history__list">
              {history.holds.map((h) => (
                <li key={h.id} className="history__row">
                  <span className="history__when">Placed {instant(h.placedAt)}</span>
                  <span className="history__what">{h.reason.replace(/_/g, ' ').toLowerCase()}</span>
                  <span className="history__meta">{h.liftedAt ? `Lifted ${instant(h.liftedAt)}${h.liftReason ? `: ${h.liftReason.replace(/_/g, ' ')}` : ''}` : 'Still held'}</span>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </details>
    </Card>
  );
}
