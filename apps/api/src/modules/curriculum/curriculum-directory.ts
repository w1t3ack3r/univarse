// Spec 0049 Q16 (operation 2): what the curriculum module (Academics) tells the calendar's rollover (Core). Reads only. The
// calendar calls it only while Academics is on for the institution (ADR-020); otherwise its report says curricula weren't
// checked.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { versionFor } from '@univarse/domain';

@Injectable()
export class CurriculumDirectory {
  /**
   * Of these programmes, those with a published curriculum that applies to `cohort` (spec 0048 Q25: the latest published
   * for that cohort or an earlier one); and how many of their versions for it are in review or approved, not yet published.
   */
  async coverage(tx: TenantTx, cohort: string, programmeIds: readonly string[]): Promise<{ covered: Set<string>; inReview: number }> {
    if (programmeIds.length === 0) return { covered: new Set(), inReview: 0 };
    const versions = await tx.curriculumVersion.findMany({
      where: { programmeId: { in: [...programmeIds] }, status: { in: ['PUBLISHED', 'IN_REVIEW', 'APPROVED'] }, cohort: { lte: cohort } },
      select: { id: true, programmeId: true, cohort: true, status: true },
    });
    const covered = new Set<string>();
    for (const id of programmeIds) if (versionFor(versions.filter((v) => v.programmeId === id && v.status === 'PUBLISHED'), cohort)) covered.add(id);
    return { covered, inReview: versions.filter((v) => v.status !== 'PUBLISHED').length };
  }
}
