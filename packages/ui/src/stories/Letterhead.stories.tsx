import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../letterhead.css';
import { Letterhead } from '../index';

const sheet = {
  name: 'Lagoon University of Technology',
  motto: 'Knowledge for service',
  address: ['P.M.B. 1234', 'Akoka Road, Yaba', 'Lagos State'],
  phones: ['+234 803 123 4567', '+234 802 765 4321'],
  email: 'registry@example.edu.ng',
  website: 'www.example.edu.ng',
  colour: '#0B3D91',
};
/** A placeholder mark, not an institution's crest. */
const mark = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="24" r="23" fill="#0B3D91"/><path d="M14 30V18l10 5 10-5v12l-10 5z" fill="#fff"/></svg>')}`;

const meta = { title: 'Components/Letterhead', component: Letterhead, args: { sheet, logoSrc: mark } } satisfies Meta<typeof Letterhead>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every word is text, never a picture of it. */
export const Full: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    for (const words of [sheet.name, sheet.motto, 'Akoka Road, Yaba', sheet.email]) await expect(c.getByText(words)).toBeInTheDocument();
  },
};
/** Only the address is needed (C4); no colour gives an ink rule. */
export const Least: Story = { args: { sheet: { ...sheet, motto: null, phones: [], email: null, website: null, colour: null }, logoSrc: null } };

/** To scale: at any width, the same proportions, and nothing past the page's edge. */
export const LongNames: Story = {
  args: { sheet: { ...sheet, name: 'Federal University of Agriculture, Environmental Sciences and Allied Technologies, Umuagwo', email: 'office-of-the-registrar.academic-affairs@environmental-sciences.example.edu.ng' } },
  render: (args) => (
    <div style={{ display: 'grid', gap: 24 }}>
      {[840, 420].map((w) => (
        <div key={w} style={{ width: w }} data-testid={`w${String(w)}`}>
          <Letterhead {...args} />
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const find = (from: HTMLElement, what: string) => {
      const el = from.querySelector<HTMLElement>(what);
      if (!el) throw new Error(`not drawn: ${what}`);
      return el;
    };
    const share: number[] = [];
    for (const w of [840, 420]) {
      const page = find(canvasElement, `[data-testid=w${String(w)}] .lh__page`);
      await expect(page.scrollWidth).toBe(page.clientWidth);
      share.push(find(page, '.lh__name').getBoundingClientRect().height / page.getBoundingClientRect().width);
    }
    await expect(Math.max(...share) - Math.min(...share)).toBeLessThan(0.01);
  },
};
