import { InstagramApiError } from "../errors.js";
import type { FeedInsightsOptions } from "../types.js";
import { igRequest, type IgRequestContext } from "./request.js";
import { pythonJsonDumpsCompact } from "./signature.js";

/**
 * Account and post insights.
 *
 * These do not come from the ordinary media endpoints — they go through
 * `ads/graphql/`, the same interface the Creator Studio uses, addressed by an
 * opaque `doc_id` per query. The doc ids and surface names are transcribed from
 * aiograpi; they are server-side query identifiers, so a wrong one is not a
 * subtly different result but no result at all.
 *
 * Only professional (business or creator) accounts have insights. A personal
 * account gets a null `business_manager` back rather than an error, which is
 * why that case is checked explicitly.
 */

/** Identifies the account-overview query. */
const ACCOUNT_DOC_ID = 2449243051851783;

/** Identifies the post-grid query behind the top-posts list. */
const POST_GRID_DOC_ID = 2345520318892697;

/** Identifies the single-post insights query (inline_insights_node). */
const MEDIA_DOC_ID = 3221905377882880;

/**
 * Re-exported here so callers of the private layer see the same vocabulary as
 * the public types module — the enumerations live in `../types.js` because
 * that module has no `private/**` dependency and is safe to import from a
 * browser bundle.
 */
export {
  INSIGHTS_DATA_ORDERINGS,
  INSIGHTS_TIME_FRAMES,
  INSIGHTS_POST_TYPES
} from "../types.js";
export type {
  InsightsDataOrdering,
  InsightsTimeFrame,
  InsightsPostType,
  FeedInsightsOptions
} from "../types.js";

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : null;
}

/** Walk a path through the GraphQL envelope, returning null at the first gap. */
function dig(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;

  for (const key of path) {
    const record = asRecord(current);
    if (!record) return null;
    current = record[key];
  }

  return current ?? null;
}

/**
 * Build the `ads/graphql/` body.
 *
 * `query_params` is a JSON *string* nested inside the payload, and upstream
 * serializes it without spaces — the exact bytes reach Instagram, so the
 * formatting is part of the request rather than a local style choice.
 */
function graphqlBody(
  surface: string,
  docId: number,
  queryParams: Record<string, unknown>
): Record<string, unknown> {
  return {
    surface,
    doc_id: docId,
    locale: "en_US",
    vc_policy: "insights_policy",
    strip_nulls: false,
    strip_defaults: false,
    query_params: pythonJsonDumpsCompact(queryParams)
  };
}

function requireUserId(context: IgRequestContext): string {
  const userId = context.session.dsUserId;

  if (!userId) {
    throw new InstagramApiError({
      code: "UNAUTHORIZED",
      status: 401,
      retryable: false,
      message: "Instagramセッションの有効期限が切れました。アカウントを再登録してください。"
    });
  }

  return userId;
}

const NOT_PROFESSIONAL = new InstagramApiError({
  code: "FORBIDDEN",
  status: 403,
  retryable: false,
  message:
    "インサイトはプロアカウント（ビジネス・クリエイター）でのみ利用できます。" +
    "Instagramアプリの設定からプロアカウントに切り替えてください。"
});

/**
 * The account overview.
 *
 * Returns the `business_manager` object with a `status` block added: the
 * shape callers typically expect for reporting whether insights were
 * available separately from the data itself.
 */
export async function getAccountInsights(context: IgRequestContext): Promise<unknown> {
  const userId = requireUserId(context);

  const payload = await igRequest(
    {
      path: "ads/graphql/",
      method: "POST",
      skipDefaultData: true,
      data: graphqlBody("account", ACCOUNT_DOC_ID, {
        IgInsightsGridMediaImage_SIZE: 360,
        activityTab: true,
        audienceTab: true,
        contentTab: true,
        query_params: { access_token: "", id: userId }
      })
    },
    context
  );

  const businessManager = asRecord(
    dig(payload, "data", "shadow_instagram_user", "business_manager")
  );

  if (!businessManager) throw NOT_PROFESSIONAL;

  return {
    status: { has_insights: true, account_type: "professional" },
    ...businessManager,
    // The insights response carries the weekly *change* in followers but not
    // the number itself, so it has to be read from the profile.
    followers_unit: {
      ...asRecord(businessManager.followers_unit),
      follower_count: await readFollowerCount(userId, context)
    }
  };
}

/** The follower count, or 0 if the profile could not be read. */
async function readFollowerCount(userId: string, context: IgRequestContext): Promise<number> {
  try {
    const profile = await igRequest<unknown>({ path: `users/${userId}/info/` }, context);
    const count = asRecord(dig(profile, "user"))?.follower_count;
    return typeof count === "number" ? count : 0;
  } catch (error) {
    // A missing count is a worse dashboard, not a failed one — the rest of the
    // insights are already in hand.
    console.error(
      "[hirogram-api] フォロワー数を取得できませんでした:",
      error instanceof Error ? error.message : error
    );
    return 0;
  }
}

/**
 * The top-posts grid.
 *
 * Upstream pages through the whole history with a pause between requests; this
 * takes the first page only. Callers typically show at most a handful of
 * posts, and the grid is already ordered by reach, so later pages would be
 * discarded.
 */
export async function getFeedInsights(
  context: IgRequestContext,
  options: FeedInsightsOptions = {}
): Promise<unknown[]> {
  const userId = requireUserId(context);

  const payload = await igRequest(
    {
      path: "ads/graphql/",
      method: "POST",
      skipDefaultData: true,
      data: graphqlBody("post_grid", POST_GRID_DOC_ID, {
        IgInsightsGridMediaImage_SIZE: 480,
        count: 200,
        dataOrdering: options.dataOrdering ?? "REACH_COUNT",
        postType: options.postType ?? "ALL",
        timeframe: options.timeframe ?? "TWO_YEARS",
        search_base: "USER",
        is_user: "true",
        queryParams: { access_token: "", id: userId }
      })
    },
    context
  );

  if (!dig(payload, "data", "shadow_instagram_user", "business_manager")) {
    throw NOT_PROFESSIONAL;
  }

  const edges = dig(
    payload,
    "data",
    "shadow_instagram_user",
    "business_manager",
    "top_posts_unit",
    "top_posts",
    "edges"
  );

  return Array.isArray(edges) ? edges : [];
}

/**
 * Insights for a single post.
 *
 * Uses the `post` surface, addressed by the numeric media pk (not the media id
 * with the `_userid` suffix). The response nests the numbers the in-app
 * insights sheet shows — reach split by follow status, impression surfaces,
 * saves, shares, profile actions — under `inline_insights_node`. A post that is
 * too recent, or one made before the account became professional, comes back
 * with the node missing rather than zeroed.
 */
export async function getMediaInsights(
  mediaPk: string,
  context: IgRequestContext
): Promise<unknown> {
  requireUserId(context);

  const payload = await igRequest(
    {
      path: "ads/graphql/",
      method: "POST",
      skipDefaultData: true,
      data: graphqlBody("post", MEDIA_DOC_ID, {
        query_params: { access_token: "", id: mediaPk }
      })
    },
    context
  );

  const media = asRecord(dig(payload, "data", "instagram_post_by_igid"));

  if (!media) {
    throw new InstagramApiError({
      code: "NOT_FOUND",
      status: 404,
      retryable: false,
      message: "この投稿のインサイトを取得できませんでした。投稿IDを確認してください。"
    });
  }

  if (!asRecord(media.inline_insights_node)) {
    throw new InstagramApiError({
      code: "NOT_FOUND",
      status: 404,
      retryable: false,
      message:
        "この投稿にはまだインサイトデータがありません。" +
        "プロアカウント切替前の投稿、または集計中の新しい投稿の可能性があります。"
    });
  }

  return media;
}

export const __testing = { dig, graphqlBody, ACCOUNT_DOC_ID, POST_GRID_DOC_ID, MEDIA_DOC_ID };
