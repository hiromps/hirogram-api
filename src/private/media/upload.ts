import { InstagramApiError } from "../../errors.js";
import type { InstagramMediaType, InstagramUploadResult } from "../../types.js";
import type { IgRequestContext } from "../request.js";
import {
  configureAlbum,
  configurePhoto,
  configurePhotoStory,
  configureVideo,
  configureVideoStory,
  type AlbumChild,
  type MediaSize
} from "./configure.js";
import { readImageDimensions, readVideoDimensions } from "./dimensions.js";
import { MAX_VIDEO_DURATION_SECONDS, formatDuration } from "./duration.js";
import { generateUploadId, uploadPhotoBytes, uploadVideoBytes } from "./rupload.js";

/**
 * Publishing, end to end: bytes in, a post on the account out.
 *
 * The two halves — pushing bytes to rupload and configuring them into a post —
 * are separate calls to Instagram with no transaction between them. A failure
 * after the bytes land leaves an orphaned upload that Instagram discards on its
 * own, so retrying is safe and always starts over rather than resuming.
 */

type SourceMedia = { bytes: Buffer; contentType: string };

function isVideo(contentType: string): boolean {
  return contentType.startsWith("video/");
}

/**
 * Pull the id and shortcode out of a configure response.
 *
 * The media object sits at the top level for feed posts and under `media` for
 * stories, and Instagram has moved it before.
 */
function toUploadResult(payload: unknown, mediaType: InstagramMediaType): InstagramUploadResult {
  const record = (payload ?? {}) as Record<string, unknown>;
  const media = (record.media ?? record) as Record<string, unknown>;

  const id = media.pk ?? media.id;
  if (id === undefined || id === null || id === "") {
    throw new InstagramApiError({
      code: "BAD_GATEWAY",
      status: 502,
      retryable: false,
      message: "投稿は受け付けられましたが、Instagramから投稿IDが返りませんでした。"
    });
  }

  const code = typeof media.code === "string" ? media.code : null;

  return {
    id: String(id),
    code,
    status: typeof record.status === "string" ? record.status : "ok",
    mediaType,
    url: code ? `https://www.instagram.com/p/${code}/` : undefined
  };
}

/** Push one file and report back what the configure step needs to know. */
async function pushMedia(
  source: SourceMedia,
  options: { isSidecar?: boolean; forStory?: boolean },
  context: IgRequestContext
): Promise<{ uploadId: string; size: MediaSize; durationMs: number | null }> {
  if (isVideo(source.contentType)) {
    const { width, height, durationMs } = readVideoDimensions(source.bytes);

    // The length check runs **before sending any bytes**. Skipping this would
    // mean sending hundreds of MB to Instagram only to be rejected at the
    // configure step afterward. A caller-side pre-check can cover the common
    // case, but is trivially bypassable, so this check is not optional.
    if (durationMs > MAX_VIDEO_DURATION_SECONDS * 1000) {
      throw new InstagramApiError({
        code: "INVALID_INPUT",
        status: 400,
        retryable: false,
        message: `動画は${formatDuration(MAX_VIDEO_DURATION_SECONDS)}以内にしてください（選択された動画は${formatDuration(durationMs / 1000)}です）。`
      });
    }

    const { uploadId } = await uploadVideoBytes(
      {
        bytes: source.bytes,
        contentType: source.contentType,
        durationMs,
        width,
        height,
        isSidecar: options.isSidecar,
        forStory: options.forStory
      },
      context
    );

    return { uploadId, size: { width, height }, durationMs };
  }

  const size = readImageDimensions(source.bytes);
  const { uploadId } = await uploadPhotoBytes(
    { bytes: source.bytes, contentType: source.contentType, isSidecar: options.isSidecar },
    context
  );

  return { uploadId, size, durationMs: null };
}

/** Publish a single photo or video to the feed. */
export async function publishToFeed(
  source: SourceMedia,
  caption: string,
  context: IgRequestContext
): Promise<InstagramUploadResult> {
  const pushed = await pushMedia(source, {}, context);

  if (pushed.durationMs !== null) {
    const payload = await configureVideo(
      {
        uploadId: pushed.uploadId,
        caption,
        size: pushed.size,
        durationMs: pushed.durationMs
      },
      context
    );
    return toUploadResult(payload, "video");
  }

  const payload = await configurePhoto(
    { uploadId: pushed.uploadId, caption, size: pushed.size },
    context
  );
  return toUploadResult(payload, "photo");
}

/** Publish a single photo or video as a story. */
export async function publishToStory(
  source: SourceMedia,
  context: IgRequestContext
): Promise<InstagramUploadResult> {
  const pushed = await pushMedia(source, { forStory: true }, context);

  if (pushed.durationMs !== null) {
    const payload = await configureVideoStory(
      { uploadId: pushed.uploadId, size: pushed.size, durationMs: pushed.durationMs },
      context
    );
    return toUploadResult(payload, "video");
  }

  const payload = await configurePhotoStory(
    { uploadId: pushed.uploadId, size: pushed.size },
    context
  );
  return toUploadResult(payload, "photo");
}

/**
 * Publish several files as one album.
 *
 * Children are uploaded one at a time rather than concurrently: a burst of
 * parallel uploads from one account is exactly the pattern Instagram rate
 * limits, and an album is at most ten files.
 */
export async function publishAlbum(
  sources: SourceMedia[],
  caption: string,
  context: IgRequestContext
): Promise<InstagramUploadResult> {
  if (sources.length < 2 || sources.length > 10) {
    throw new InstagramApiError({
      code: "INVALID_INPUT",
      status: 400,
      retryable: false,
      message: "アルバム投稿には2〜10件のファイルが必要です。"
    });
  }

  const children: AlbumChild[] = [];

  for (const source of sources) {
    const pushed = await pushMedia(source, { isSidecar: true }, context);

    children.push(
      pushed.durationMs !== null
        ? {
            kind: "video",
            uploadId: pushed.uploadId,
            size: pushed.size,
            durationMs: pushed.durationMs
          }
        : { kind: "photo", uploadId: pushed.uploadId, size: pushed.size }
    );
  }

  const payload = await configureAlbum(
    { uploadId: generateUploadId(), caption, children },
    context
  );

  return toUploadResult(payload, "album");
}

export const __testing = { toUploadResult, isVideo };
