// Spec 0050 Q18, C10: template 1 of the letterhead, drawn from what a version holds. The page's preview and, from
// Phase 3, the printed document are this same component, so they can't differ. A change to how it looks is a new
// template: versions already published name this one. Styles: letterhead.css.
import type { CSSProperties } from 'react';

export interface LetterheadSheet {
  readonly name: string;
  readonly motto: string | null;
  readonly address: readonly string[];
  readonly phones: readonly string[];
  readonly email: string | null;
  readonly website: string | null;
  /** `#RRGGBB`, for the rule only: some colours can't be read as text on white paper. */
  readonly colour: string | null;
}

/** The top of an A4 page, to scale with whatever width it's given. `logoSrc`: null when there's no logo. */
export function Letterhead({ sheet, logoSrc }: { sheet: LetterheadSheet; logoSrc: string | null }) {
  const reach = [...sheet.phones, sheet.email, sheet.website].filter((x): x is string => x !== null);
  return (
    <div className="lh" style={sheet.colour ? ({ '--lh-brand': sheet.colour } as CSSProperties) : undefined}>
      <div className="lh__page">
        <div className="lh__head">
          {logoSrc ? <img className="lh__logo" src={logoSrc} alt="" /> : null}
          <div className="lh__who">
            <p className="lh__name">{sheet.name}</p>
            {sheet.motto ? <p className="lh__motto">{sheet.motto}</p> : null}
          </div>
          <div className="lh__contact">
            {[sheet.address, reach].map((lines, i) =>
              lines.length > 0 ? (
                <p key={i}>
                  {lines.map((l, n) => (
                    <span key={n}>{l}</span>
                  ))}
                </p>
              ) : null,
            )}
          </div>
        </div>
        <div className="lh__rule" />
      </div>
    </div>
  );
}
