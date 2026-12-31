/** Spec 0050 Q11: binds a secret to its institution, connection and field, so one copied onto another row won't decrypt. */
export const integrationSecretAad = (tenantId: string, connectionId: string, field: string) => `${tenantId}:integration_secret:${connectionId}:${field}`;
