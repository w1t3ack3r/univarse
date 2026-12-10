import { AlertCircle, Check, Clock, ShieldCheck } from '@univarse/ui';
import { regulatorShort, STANDINGS, type Standing } from './words';

/** One regulator's standing as a chip: its name and the words, with an icon; the colour is the third signal. */
export function StandingChip({ s, withName = true }: { s: Standing; withName?: boolean }) {
  const { words, tone } = STANDINGS[s.standing];
  const Icon = tone === 'good' ? ShieldCheck : tone === 'bad' ? AlertCircle : tone === 'fair' ? Check : Clock;
  return (
    <span className={`standing standing--${tone}`} title={withName ? s.name : undefined}>
      <Icon size={14} />
      {withName ? `${regulatorShort(s)}: ` : ''}
      {words}
    </span>
  );
}
