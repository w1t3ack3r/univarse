import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ConsoleShell, PageSkeleton } from '../../components/console-shell';
import { ImportsView } from './imports-view';

export const metadata: Metadata = { title: 'Imports' };

export default function ImportsPage() {
  return (
    <ConsoleShell>
      <Suspense fallback={<PageSkeleton />}>
        <ImportsView />
      </Suspense>
    </ConsoleShell>
  );
}
