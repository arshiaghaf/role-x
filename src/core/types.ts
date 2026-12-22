export interface Affiliation {
  companyId: string;
  role?: string;
  evidence: string;
  /** Explicit organization evidence for a company without a bundled registry entry. */
  company?: { name: string; handle?: string };
}

export interface Company {
  id: string;
  name: string;
  handles: readonly string[];
  aliases: readonly string[];
  initials: string;
  /** Explicit product/team labels, scoped to this company rather than a job title vocabulary. */
  workAreas?: readonly string[];
  /** Reviewed product identities; require an explicit role/work claim before mapping to this company. */
  productHandles?: readonly string[];
  productNames?: readonly string[];
  /** Legacy cached metadata is ignored; current registry entries never supply asset paths. */
  logo?: string;
}

/** Public checkmark classification; none of these values establishes personhood. */
export type VerifiedType = 'business' | 'government' | 'blue';

export interface BioObservation {
  handle: string;
  bio: string;
  bioHash: string;
  observedAt: number;
  affiliations: Affiliation[];
  /** Independently dated public metadata, never refreshed by a bio-only observation. */
  verification?: { type: VerifiedType; observedAt: number };
}
