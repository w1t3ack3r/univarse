// Spec 0033 Q9, Q10; spec 0050 Q17: why a colour or logo is refused, the same from the console and from the institution.
import type { LogoProblem } from '@univarse/domain';
import { ProblemError } from '../errors/problem.js';

const LOGO_REFUSED: Readonly<Record<LogoProblem, string>> = {
  too_large: 'The logo must be 256 KB or smaller',
  not_png_or_webp: 'The logo must be a PNG or WebP image',
  too_many_pixels: 'The logo must be 1024 × 1024 pixels or smaller',
};

export const colourRefused = () =>
  Object.assign(new ProblemError(422, 'tenant.color_contrast', 'That colour can’t carry readable text'), { errors: [{ path: 'primaryColor', code: 'contrast', message: 'Neither white nor the brand ink reaches 4.5:1 on this colour' }] });

export const logoRefused = (problem: LogoProblem) =>
  Object.assign(new ProblemError(422, 'tenant.logo_refused', LOGO_REFUSED[problem]), { errors: [{ path: 'logo', code: problem, message: LOGO_REFUSED[problem] }] });
