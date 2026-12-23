import type { CommunityLimits } from "./types.ts"

/** Built-in value and accepted range of the community limits; the host picks inside the range and an organization below the host. */
export const COMMUNITY_LIMITS = {
  contributorName: { value: 200, max: 1_000 },
  contributorBio: { value: 2_000, max: 20_000 },
  creditsPerRevision: { value: 16, max: 1_000 },
  commentBody: { value: 5_000, max: 50_000 },
  displayName: { value: 100, max: 1_000 },
  moderationNote: { value: 1_000, max: 10_000 },
  commentsPerAuthorPending: { value: 20, max: 1_000 },
  eraseBatch: { value: 100, max: 500 },
} as const satisfies Record<keyof CommunityLimits, { value: number; max: number }>

export const COMMUNITY_LIMIT_DEFAULTS = Object.fromEntries(Object.entries(COMMUNITY_LIMITS).map(([name, { value }]) => [name, value])) as Required<CommunityLimits>
