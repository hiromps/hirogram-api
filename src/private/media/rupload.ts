import { randomInt, randomUUID } from "node:crypto";

import { igUpload, type IgRequestContext } from "../request.js";
import { pythonJsonDumps } from "../signature.js";
import { prepareImageForUpload } from "./prepare-image.js";

/**
 * The rupload endpoints — where the media bytes actually go.
 *
 * Publishing is two separate calls: the bytes are pushed here first and
 * identified by an `upload_id` that the caller invents, then a `media/configure`
 * call turns that id into a post. Nothing is visible on the account until the
 * configure step, so an upload that fails halfway leaves no trace.
 *
 * The parameters below are transcribed from aiograpi rather than trimmed to
 * what looks necessary: Instagram treats the shape of an upload as part of the
 * client fingerprint, the same way it does the request headers. They are
 * serialized with pythonJsonDumps because upstream builds them with
 * `json.dumps`, whose spacing differs from JSON.stringify's and reaches
 * Instagram verbatim inside the X-Instagram-Rupload-Params header.
 */

/**
 * The retry bookkeeping the app sends; Instagram wants the field, not the
 * history. A literal upstream string, and compact unlike the surrounding dict.
 */
const RETRY_CONTEXT = '{"num_step_auto_retry":0,"num_reupload":0,"num_step_manual_retry":0}';

const IMAGE_COMPRESSION = pythonJsonDumps({
  lib_name: "moz",
  lib_version: "3.1.m",
  quality: "80"
});

export type UploadedMedia = {
  uploadId: string;
  /** The name the bytes were stored under; the sidecar flow needs it. */
  name: string;
};

/**
 * Mint an upload id.
 *
 * Instagram expects milliseconds since the epoch and uses it to correlate the
 * bytes with the later configure call, so it must be unique per upload but is
 * not otherwise interpreted.
 */
export function generateUploadId(): string {
  return String(Date.now());
}

function entityName(uploadId: string): string {
  return `${uploadId}_0_${randomInt(1_000_000_000, 9_999_999_999)}`;
}

/**
 * Push image bytes.
 *
 * `isSidecar` marks the image as one child of an album. Instagram rejects the
 * sidecar configure call if the children were uploaded without it.
 */
export async function uploadPhotoBytes(
  params: { bytes: Buffer; contentType: string; uploadId?: string; isSidecar?: boolean },
  context: IgRequestContext
): Promise<UploadedMedia> {
  const uploadId = params.uploadId ?? generateUploadId();
  const name = entityName(uploadId);

  // Instagram only takes JPEG here; a PNG comes back as a 400
  // "Image upload transcode non-retryable failure". Upstream converts inside
  // photo_rupload, so do it at the same point — every caller (feed, story,
  // album, direct) goes through here.
  const image = await prepareImageForUpload({ bytes: params.bytes, contentType: params.contentType });

  const ruploadParams: Record<string, string> = {
    retry_context: RETRY_CONTEXT,
    media_type: "1",
    xsharing_user_ids: "[]",
    upload_id: uploadId,
    image_compression: IMAGE_COMPRESSION
  };

  if (params.isSidecar) ruploadParams.is_sidecar = "1";

  await igUpload(
    {
      path: `/rupload_igphoto/${name}`,
      body: image.bytes,
      headers: {
        // Upstream narrows this from the client-wide "gzip, deflate".
        "Accept-Encoding": "gzip",
        "X-Instagram-Rupload-Params": pythonJsonDumps(ruploadParams),
        X_FB_PHOTO_WATERFALL_ID: randomUUID(),
        "X-Entity-Type": image.contentType,
        "X-Entity-Name": name,
        "X-Entity-Length": String(image.bytes.length),
        Offset: "0",
        "Content-Type": "application/octet-stream"
      }
    },
    context
  );

  return { uploadId, name };
}

type VideoRuploadInput = {
  uploadId: string;
  userId: string;
  durationMs: number;
  width: number;
  height: number;
  isSidecar?: boolean;
  forStory?: boolean;
};

function buildVideoRuploadParams(input: VideoRuploadInput): Record<string, string> {
  const base: Record<string, string> = {
    retry_context: RETRY_CONTEXT,
    media_type: "2",
    // A video is shared with its own author; unlike a photo this is not empty.
    xsharing_user_ids: pythonJsonDumps([input.userId]),
    upload_id: input.uploadId,
    upload_media_duration_ms: String(Math.trunc(input.durationMs)),
    upload_media_width: String(input.width),
    upload_media_height: String(input.height)
  };

  if (input.isSidecar) base.is_sidecar = "1";

  // A story video is uploaded with a cover frame extracted and tagged for
  // overlays; upstream prepends these rather than setting a single flag.
  return input.forStory
    ? { extract_cover_frame: "1", content_tags: "has-overlay", for_album: "1", ...base }
    : base;
}

/**
 * Push video bytes.
 *
 * Unlike a photo this only hands Instagram the file; it then transcodes
 * asynchronously, which is why the configure step has to be retried until the
 * result is ready.
 */
export async function uploadVideoBytes(
  params: {
    bytes: Buffer;
    contentType: string;
    durationMs: number;
    width: number;
    height: number;
    uploadId?: string;
    isSidecar?: boolean;
    /** Stories carry their own parameter set upstream, not just a flag. */
    forStory?: boolean;
  },
  context: IgRequestContext
): Promise<UploadedMedia> {
  const uploadId = params.uploadId ?? generateUploadId();
  const name = entityName(uploadId);

  const ruploadParams = buildVideoRuploadParams({
    uploadId,
    userId: context.session.dsUserId ?? "",
    durationMs: params.durationMs,
    width: params.width,
    height: params.height,
    isSidecar: params.isSidecar,
    forStory: params.forStory
  });

  const headers: Record<string, string> = {
    "X-Instagram-Rupload-Params": pythonJsonDumps(ruploadParams),
    X_FB_VIDEO_WATERFALL_ID: randomUUID(),
    // Upstream declares mp4 regardless of the container it was handed.
    "X-Entity-Type": "video/mp4",
    "X-Entity-Name": name,
    "X-Entity-Length": String(params.bytes.length),
    Offset: "0",
    "Content-Type": "application/octet-stream"
  };

  // An album child is uploaded as a segment, and Instagram reads these to know
  // which segment it is receiving.
  if (params.isSidecar) {
    headers["Segment-Start-Offset"] = "0";
    headers["Segment-Type"] = "3";
  }

  await igUpload({ path: `/rupload_igvideo/${name}`, body: params.bytes, headers }, context);

  return { uploadId, name };
}

export const __testing = { entityName, buildVideoRuploadParams, RETRY_CONTEXT, IMAGE_COMPRESSION };
