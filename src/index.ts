// ---------------------------------------------------------------------------
// Hirogram-API — a TypeScript client for Instagram's private (mobile-app) API.
//
// Scope: authenticated operations on accounts you control (profile, posts,
// DMs, follow graph, comments, insights, hashtags). Not a public-data
// scraper, and not a bulk-automation toolkit — see README.md for the full
// scope and non-goals.
// ---------------------------------------------------------------------------

export { InstagramApiError, messageForCode } from "./errors.js";
export type { InstagramErrorCode } from "./errors.js";

export type {
  AccountInsights,
  DirectMessage,
  DirectThread,
  FeedInsightsOptions,
  FollowListResponse,
  InboxResponse,
  InsightsDataOrdering,
  InsightsPostType,
  InsightsTimeFrame,
  InstagramMediaType,
  InstagramPost,
  InstagramProfile,
  InstagramUploadResult,
  InstagramUser,
  MediaInsights,
  TopPostInsight
} from "./types.js";
export { INSIGHTS_DATA_ORDERINGS, INSIGHTS_POST_TYPES, INSIGHTS_TIME_FRAMES } from "./types.js";

export type { HashtagResult } from "./hashtag-types.js";

export { hasMeaningfulEngagement, pickTopEngagementPosts } from "./mappers.js";

export { messageTime, toChronological } from "./message-order.js";

export {
  amountSchema,
  biographySchema,
  editProfileSchema,
  externalUrlSchema,
  instagramUsernameSchema,
  postsQuerySchema,
  profileQuerySchema,
  unknownRecordSchema
} from "./schemas.js";

export { resolveInstagramContext } from "./context.js";
export type { InstagramContext, ResolveInstagramContextParams } from "./context.js";

export { ChallengeRequiredError, TwoFactorSmsRequiredError, createInstagramSession } from "./login.js";
export type { CreateInstagramSessionParams, CreateInstagramSessionResult } from "./login.js";
export type { TwoFactorInfo, TwoFactorMethod } from "./private/login.js";

export { completeChallenge, inspectChallenge, sendChallengeCode } from "./challenge.js";
export type {
  ChallengeCompletion,
  ChallengeMethod,
  ChallengeParams,
  ChallengeState,
  SendCodeOutcome
} from "./challenge.js";

export {
  completeTwoFactorLogin,
  sendTwoFactorSms,
  TWO_FACTOR_SENTINEL_PATH
} from "./two-factor.js";
export type { TwoFactorCompletion, TwoFactorParams } from "./two-factor.js";

export { createHirogramClient } from "./client.js";
export type {
  AccountEditFields,
  CurrentAccountInfo,
  GetAllUserPostsOptions,
  HirogramClient,
  PostedComment,
  SourceMedia
} from "./client.js";

export type {
  ChallengeStore,
  PendingChallenge,
  PendingChallengeContext,
  SessionStore
} from "./stores/types.js";

export type { DeviceFingerprint } from "./private/device.js";
export type { DevicePreset } from "./private/constants.js";
export type { IgRequestContext } from "./private/request.js";
export type { IgSessionState } from "./private/session.js";
