import type { OwnerClaimConfig } from '@runeditrun/rer/modules/owner-claim';

export type { OwnerClaim, OwnerClaimConfig } from '@runeditrun/rer/modules/owner-claim';
export { OwnerClaimError, verifyOwnerClaim } from '@runeditrun/rer/modules/owner-claim';
export function configureClaim(input: OwnerClaimConfig): Readonly<OwnerClaimConfig>;
