import type { HashtagResult } from "./hashtag-types.js";
import type { InstagramPost } from "./types.js";

/**
 * Response mappers for the hashtag endpoints.
 *
 * Instagram's tag search and tag-media responses come back in more than one
 * shape depending on the endpoint, so these accept several plausible wrapper
 * keys rather than one fixed shape.
 */

export function mapHashtagResults(payload: unknown): HashtagResult[] {
  if (!payload) return [];

  // Array of results
  if (Array.isArray(payload)) {
    return payload.map(mapSingleHashtag).filter((h): h is HashtagResult => h !== null);
  }

  // Object with results/data/etc wrapper
  const obj = payload as Record<string, unknown>;
  const candidates: unknown[] = [obj.results, obj.data, obj.hashtags, obj.items];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.map(mapSingleHashtag).filter((h): h is HashtagResult => h !== null);
    }
  }

  // Flat object with a name key
  const single = mapSingleHashtag(obj);
  return single ? [single] : [];
}

function mapSingleHashtag(item: unknown): HashtagResult | null {
  if (!item || typeof item !== "object") return null;
  const obj = item as Record<string, unknown>;
  const names = [obj.name, obj.hashtag, obj.tag, obj.id];
  const name = names.find((n): n is string => typeof n === "string" && n.trim().length > 0);
  if (!name) return null;
  const mediaCount =
    typeof obj.media_count === "number"
      ? obj.media_count
      : typeof obj.count === "number"
        ? obj.count
        : typeof obj.mediaCount === "number"
          ? obj.mediaCount
          : 0;
  return { name: name.trim(), mediaCount };
}

export function mapHashtagMedia(payload: unknown): InstagramPost[] {
  if (!payload) return [];

  if (Array.isArray(payload)) {
    return payload.map(mapToPost).filter((p): p is InstagramPost => p !== null);
  }

  const obj = payload as Record<string, unknown>;
  const candidates: unknown[] = [obj.items, obj.media, obj.data, obj.results, obj.posts];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.map(mapToPost).filter((p): p is InstagramPost => p !== null);
    }
  }

  return [];
}

function mapToPost(item: unknown): InstagramPost | null {
  if (!item || typeof item !== "object") return null;
  const obj = item as Record<string, unknown>;

  const id = (obj.pk ?? obj.id ?? "") as string;
  const code = (obj.code ?? null) as string | null;
  const caption = extractCaption(obj);
  const mediaType = resolveMediaType(obj);
  const thumbnailUrl = extractThumbnail(obj);
  const takenAt =
    typeof obj.taken_at === "number" ? new Date(obj.taken_at * 1000).toISOString() : ((obj.taken_at as string) ?? null);
  const likeCount = typeof obj.like_count === "number" ? obj.like_count : typeof obj.likes === "number" ? obj.likes : null;
  const commentCount =
    typeof obj.comment_count === "number" ? obj.comment_count : typeof obj.comments === "number" ? obj.comments : null;

  // Sanitize the caption to avoid JSON-breaking characters.
  const safeCaption = (caption ?? "")
    .replace(/\\/g, "/")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .trim();

  const username = extractUsername(obj);
  const fullName =
    (typeof obj.full_name === "string" && obj.full_name) ||
    ((obj.user as Record<string, unknown> | null)?.full_name as string) ||
    null;

  return {
    id: String(id),
    code,
    caption: safeCaption,
    mediaType,
    thumbnailUrl,
    takenAt,
    likeCount,
    commentCount,
    username,
    fullName,
    videoUrl: extractVideoUrl(obj)
  };
}

/**
 * URL of the video itself. Hashtag results can mix in reels, so photo-only
 * handling is not assumed. Null for a photo post.
 */
function extractVideoUrl(obj: Record<string, unknown>): string | null {
  const direct = obj.video_url ?? obj.videoUrl;
  if (typeof direct === "string" && direct.startsWith("http")) return direct;

  const versions = obj.video_versions;
  if (Array.isArray(versions) && versions.length > 0) {
    const first = versions[0] as Record<string, unknown>;
    if (first && typeof first.url === "string") return first.url;
  }

  // A carousel holds video on its children, not the parent; use the first
  // child with video as the representative.
  const carousel = obj.carousel_media;
  if (Array.isArray(carousel)) {
    for (const item of carousel) {
      const child = extractVideoUrl(item as Record<string, unknown>);
      if (child) return child;
    }
  }

  return null;
}

function extractUsername(obj: Record<string, unknown>): string | null {
  const user = obj.user as Record<string, unknown> | null;
  const names = [obj.username, obj.owner_username, user?.username, user?.pk];
  const found = names.find((n): n is string => typeof n === "string" && n.trim().length > 0);
  return found?.trim() ?? null;
}

function extractCaption(obj: Record<string, unknown>): string | null {
  if (typeof obj.caption_text === "string" && obj.caption_text) return obj.caption_text;
  if (typeof obj.caption === "string") return obj.caption;
  // caption might be an object
  const cap = obj.caption as Record<string, unknown> | null;
  if (cap && typeof cap.text === "string") return cap.text;
  if (cap && typeof cap.caption_text === "string") return cap.caption_text;
  if (typeof obj.title === "string" && obj.title) return obj.title;
  return null;
}

function resolveMediaType(obj: Record<string, unknown>): InstagramPost["mediaType"] {
  const mt = obj.media_type ?? obj.mediaType ?? obj.type;
  if (typeof mt === "number") {
    if (mt === 1) return "photo";
    if (mt === 2) return "video";
    if (mt === 8) return "album";
  }
  if (typeof mt === "string") {
    const lower = mt.toLowerCase();
    if (lower.includes("video") || lower.includes("reel")) return "video";
    if (lower.includes("photo") || lower.includes("image")) return "photo";
    if (lower.includes("album") || lower.includes("carousel")) return "album";
  }
  return "unknown";
}

function extractThumbnail(obj: Record<string, unknown>): string | null {
  // Direct URL fields
  const urlFields = ["thumbnail_url", "thumbnailUrl", "image_url", "display_url"];
  for (const f of urlFields) {
    const v = obj[f];
    if (typeof v === "string" && v.startsWith("http")) return v;
  }
  // candidates array
  const candidates = obj.image_versions2 ?? obj.image_versions ?? obj.images;
  if (candidates && typeof candidates === "object") {
    const arr = (candidates as Record<string, unknown>).candidates ?? candidates;
    if (Array.isArray(arr) && arr.length > 0) {
      const first = arr[0] as Record<string, unknown>;
      if (first && typeof first.url === "string") return first.url;
    }
  }
  // carousel_media fallback
  const carousel = obj.carousel_media;
  if (Array.isArray(carousel) && carousel.length > 0) {
    const first = carousel[0] as Record<string, unknown>;
    return extractThumbnail(first);
  }
  return null;
}
