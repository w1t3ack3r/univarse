// Spec 0048 Q16: the institution's curriculum approval chain, projected from its profile once, only into an institution
// with none, so a second run adds nothing and the institution's own changes are never overwritten.
import type { TenantTx } from './tenant.js';

/** What packages/domain's `approvalChainProjection` returns. */
export interface ProjectableChainStage {
  readonly holder: { readonly kind: 'OFFICE' | 'BODY'; readonly key: string };
  readonly enabled: boolean;
}

/** Writes the curriculum chain if the institution has none, in `tx` (scoped to `tenantId`). Returns whether it wrote. */
export async function projectApprovalChain(tx: TenantTx, tenantId: string, stages: readonly ProjectableChainStage[]): Promise<boolean> {
  if (stages.length === 0 || (await tx.approvalChain.count({ where: { key: 'curriculum' } })) > 0) return false;
  const chain = await tx.approvalChain.create({ data: { tenantId, key: 'curriculum' }, select: { id: true } });
  await tx.approvalStage.createMany({ data: stages.map((s, position) => ({ tenantId, chainId: chain.id, position, holderKind: s.holder.kind, holderKey: s.holder.key, enabled: s.enabled })) });
  return true;
}
