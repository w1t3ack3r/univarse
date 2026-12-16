import { AlertCircle, ArrowLeft, Check, Clock, Close, FileText } from '@univarse/ui';
import { curriculumDocumentUrl } from '@/lib/client-api';
import { dayWords, OUTCOMES, STAGE_STATES, SUBMISSION_STATES, type Stage, type Version } from '../words';
import { ReviewActions } from './ReviewActions';

const MARKS: Record<Stage['state'], typeof Check> = { APPROVED: Check, RETURNED: ArrowLeft, REJECTED: Close, WAITING: Clock, PENDING: Clock };

/** A decision's documents, each a link the browser downloads (the API decides who may read it). */
function Documents({ versionId, docs }: { versionId: string; docs: readonly { id: string; name: string }[] }) {
  if (docs.length === 0) return null;
  return (
    <ul className="vdocs" aria-label="Documents">
      {docs.map((d) => {
        const href = curriculumDocumentUrl(versionId, d.id);
        return href ? (
          <li key={d.id}>
            <a className="vdocs__link" href={href} download>
              <FileText size={16} aria-hidden="true" />
              {d.name}
            </a>
          </li>
        ) : null;
      })}
    </ul>
  );
}

/**
 * Spec 0048 Q16 to Q20, Q25: the review as a trail of stages, each with its decision, comment and documents (to those with
 * a part in it; others see the stages and outcomes); the regulators' decisions, never a stage; and what the person may
 * do next. Everything shown and offered follows what the API answered.
 */
export function Review({ v }: { v: Version }) {
  const r = v.review;
  const acts = v.can.submit || v.can.withdraw || v.can.decide || v.can.publish || v.can.recordRegulator;
  return (
    <section className="uv-card pcard vreview" aria-labelledby="review-title">
      <h2 id="review-title" className="pcard__title">
        Review
      </h2>
      {r === null ? (
        <p className="vreview__none">Not submitted yet. Once it is, each stage of the institution’s approval chain decides it in turn.</p>
      ) : (
        <>
          <p className="vreview__sum">
            <strong>{SUBMISSION_STATES[r.status]}.</strong> Submission {r.number}, sent {dayWords(r.submittedAt)}
            {r.submittedBy ? ` by ${r.submittedBy.displayName}` : ''}.
          </p>
          <ol className="trail">
            {r.stages.map((s, i) => {
              const Mark = MARKS[s.state];
              const d = s.decision;
              return (
                <li key={`${s.kind}-${s.key}-${String(i)}`} className="trail__stage" data-state={s.state.toLowerCase()}>
                  <span className="trail__mark" aria-hidden="true">
                    <Mark size={16} />
                  </span>
                  <div className="trail__body">
                    <p className="trail__name">
                      {s.name}
                      {s.at ? <span className="trail__at"> of {s.at}</span> : null}
                    </p>
                    <p className="trail__state">{STAGE_STATES[s.state]}</p>
                    {s.vacant ? (
                      <p className="trail__vacant">
                        <AlertCircle size={16} aria-hidden="true" />
                        Nobody holds this office now. It waits until someone is appointed, or acts in it.
                      </p>
                    ) : null}
                    {d ? (
                      <div className="trail__decision">
                        <p className="trail__who">
                          {d.decidedBy ? `${d.decidedBy.displayName}, ` : ''}
                          {dayWords(d.decidedAt)}
                          {d.bodyDecidedOn ? ` · met on ${dayWords(d.bodyDecidedOn)}` : ''}
                          {d.bodyReference ? ` · ${d.bodyReference}` : ''}
                        </p>
                        {d.comment ? <blockquote className="trail__comment">{d.comment}</blockquote> : null}
                        <Documents versionId={v.id} docs={d.documents} />
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}

      <div className="vregulators">
        <h3 className="vregulators__title">Regulators’ decisions</h3>
        {v.regulatorDecisions.length === 0 ? (
          <p className="vreview__none">No regulator decision recorded. A regulator’s decision is recorded beside the review, never as one of its stages.</p>
        ) : (
          <ul className="vregulators__list">
            {v.regulatorDecisions.map((g) => (
              <li key={g.id} className="vregulator">
                <p className="vregulator__head">
                  <strong>{v.regulators.find((x) => x.key === g.regulator)?.name ?? g.regulator.toUpperCase()}</strong>
                  <span className={`vstatus vstatus--${g.outcome === 'NOT_APPROVED' ? 'rejected' : 'approved'}`}>{OUTCOMES[g.outcome]}</span>
                </p>
                <p className="trail__who">
                  Decided {dayWords(g.decidedOn)}
                  {g.reference ? ` · ${g.reference}` : ''}
                </p>
                {g.conditions ? <blockquote className="trail__comment">{g.conditions}</blockquote> : null}
                <Documents versionId={v.id} docs={g.documents} />
              </li>
            ))}
          </ul>
        )}
      </div>

      {acts ? <ReviewActions v={v} /> : null}
    </section>
  );
}
