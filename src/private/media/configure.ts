import { randomInt, randomUUID } from "node:crypto";

import { InstagramApiError } from "../../errors.js";
import { APP_VERSION, VERSION_CODE } from "../constants.js";
import { igRequest, type IgRequestContext } from "../request.js";
import { pythonJsonDumps } from "../signature.js";

/**
 * The configure calls — what turns uploaded bytes into a post.
 *
 * Every field here is transcribed from aiograpi. Most of them describe a camera
 * and an editing session that never happened, and none of them are optional in
 * practice: Instagram reads the payload as evidence that a real app produced
 * the media, so a lean payload is a worse payload.
 */

/** aiograpi's config.SOFTWARE, with the device's own values substituted in. */
const SOFTWARE_TEMPLATE =
  "{model}-user+{android_release}+OPR1.170623.032+V10.2.3.0.OAGMIXM+release-keys";

/** aiograpi's config.SUPPORTED_CAPABILITIES, sent with every story. */
const SUPPORTED_CAPABILITIES = [
  {
    value:
      "119.0,120.0,121.0,122.0,123.0,124.0,125.0,126.0,127.0,128.0," +
      "129.0,130.0,131.0,132.0,133.0,134.0,135.0,136.0,137.0,138.0," +
      "139.0,140.0,141.0,142.0",
    name: "SUPPORTED_SDK_VERSIONS"
  },
  { value: "14", name: "FACE_TRACKER_VERSION" },
  { value: "ETC2_COMPRESSION", name: "COMPRESSION" },
  { value: "gyroscope_enabled", name: "gyroscope" }
];

/** The in-app navigation the Android client reports for a feed post. */
const FEED_NAV_CHAIN =
  "8rL:self_profile:4,ProfileMediaTabFragment:self_profile:5," +
  "UniversalCreationMenuFragment:universal_creation_menu:7," +
  "ProfileMediaTabFragment:self_profile:8," +
  "MediaCaptureFragment:tabbed_gallery_camera:9," +
  "Dd3:photo_filter:10," +
  "FollowersShareFragment:metadata_followers_share:11";

/**
 * No location is ever attached, but the field is still sent.
 * aiograpi's location_build returns this for an absent location.
 */
const NO_LOCATION = "{}";

/**
 * Transcoding runs after the bytes land, so the first configure attempts fail
 * with "Transcode not finished yet". Upstream retries for over ten minutes;
 * that does not fit in a short-lived function invocation, so this gives up
 * well inside a typical serverless budget and leaves it to the caller to
 * retry later.
 */
const TRANSCODE_FIRST_WAIT_MS = 3_000;
const TRANSCODE_RETRY_WAIT_MS = 10_000;
const TRANSCODE_MAX_ATTEMPTS = 12;

/**
 * One deliberate deviation from upstream: it writes the crop and zoom values as
 * Python floats, so `1080 * 1.0` serializes as `1080.0` and `crop_zoom` as
 * `1.0`. JavaScript has no way to distinguish those from integers, so they go
 * out as `1080` and `1`. Instagram parses the body as JSON, where the two are
 * the same number — the difference would only matter if the raw bytes were
 * fingerprinted, and the signature is computed over the body it receives.
 */

export type MediaSize = { width: number; height: number };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The EXIF-style timestamp the camera would have written. */
function dateTimeOriginal(now = new Date()): string {
  const p = (value: number, size = 2): string => String(value).padStart(size, "0");
  return (
    `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}T` +
    `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.000Z`
  );
}

/** The `device` object Instagram expects inside a configure payload. */
function deviceBlock(context: IgRequestContext): Record<string, unknown> {
  const { settings } = context.session.device;
  return {
    app_version: APP_VERSION,
    android_version: settings.android_version,
    android_release: settings.android_release,
    dpi: settings.dpi,
    resolution: settings.resolution,
    manufacturer: settings.manufacturer,
    device: settings.device,
    model: settings.model,
    cpu: settings.cpu,
    version_code: VERSION_CODE
  };
}

function software(context: IgRequestContext): string {
  const { settings } = context.session.device;
  return SOFTWARE_TEMPLATE.replace("{model}", settings.model).replace(
    "{android_release}",
    settings.android_release
  );
}

/** Instagram reports a still-transcoding video as an ordinary failure. */
function isTranscodePending(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Transcode not finished yet");
}

export async function configurePhoto(
  params: { uploadId: string; caption: string; size: MediaSize },
  context: IgRequestContext
): Promise<unknown> {
  const { width, height } = params.size;
  const timestamp = dateTimeOriginal();

  return igRequest(
    {
      path: "media/configure/",
      method: "POST",
      data: {
        timezone_offset: String(context.session.timezoneOffset),
        camera_model: context.session.device.settings.model,
        camera_make: context.session.device.settings.manufacturer,
        scene_type: "?",
        nav_chain: FEED_NAV_CHAIN,
        date_time_original: timestamp,
        date_time_digitalized: timestamp,
        creation_logger_session_id: context.session.device.clientSessionId,
        scene_capture_type: "standard",
        software: software(context),
        multi_sharing: "1",
        location: NO_LOCATION,
        media_folder: "Camera",
        source_type: "4",
        caption: params.caption,
        upload_id: params.uploadId,
        device: deviceBlock(context),
        usertags: pythonJsonDumps({ in: [] }),
        edits: {
          crop_original_size: [width, height],
          crop_center: [0.0, 0.0],
          crop_zoom: 1.0
        },
        extra: { source_width: width, source_height: height }
      }
    },
    context
  );
}

/**
 * Configure an uploaded video, waiting out the transcode.
 *
 * Throws TIMEOUT rather than a generic failure when the wait runs out, so the
 * caller can tell "not ready yet, try again" apart from "Instagram refused it".
 */
export async function configureVideo(
  params: { uploadId: string; caption: string; size: MediaSize; durationMs: number },
  context: IgRequestContext
): Promise<unknown> {
  const { width, height } = params.size;
  const durationSeconds = params.durationMs / 1000;

  const data = {
    multi_sharing: "1",
    creation_logger_session_id: context.session.device.clientSessionId,
    upload_id: params.uploadId,
    source_type: "4",
    location: NO_LOCATION,
    poster_frame_index: 0,
    length: durationSeconds,
    audio_muted: false,
    usertags: pythonJsonDumps({ in: [] }),
    filter_type: "0",
    date_time_original: dateTimeOriginal(),
    timezone_offset: String(context.session.timezoneOffset),
    clips: [{ length: durationSeconds, source_type: "4" }],
    extra: { source_width: width, source_height: height },
    device: deviceBlock(context),
    caption: params.caption
  };

  await delay(TRANSCODE_FIRST_WAIT_MS);

  for (let attempt = 0; attempt < TRANSCODE_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await igRequest({ path: "media/configure/", method: "POST", query: { video: 1 }, data }, context);
    } catch (error) {
      if (!isTranscodePending(error)) throw error;
      await delay(TRANSCODE_RETRY_WAIT_MS);
    }
  }

  throw new InstagramApiError({
    code: "TIMEOUT",
    status: 504,
    retryable: true,
    message: "動画の変換がInstagram側で完了しませんでした。しばらくしてから再度お試しください。"
  });
}

/** Shared between the photo and video story payloads. */
function storyBase(
  params: { uploadId: string; size: MediaSize },
  context: IgRequestContext
): Record<string, unknown> {
  const { width, height } = params.size;
  const timestamp = Math.floor(Date.now() / 1000);

  return {
    supported_capabilities_new: pythonJsonDumps(SUPPORTED_CAPABILITIES),
    has_original_sound: "1",
    camera_session_id: context.session.device.clientSessionId,
    scene_capture_type: "",
    timezone_offset: String(context.session.timezoneOffset),
    client_shared_at: String(timestamp - 5),
    story_sticker_ids: "",
    media_folder: "Camera",
    configure_mode: "1",
    source_type: "4",
    creation_surface: "camera",
    // Upstream backdates this; a story "taken" the instant it is posted reads
    // as automation.
    imported_taken_at: timestamp - 3 * 24 * 3600,
    capture_type: "normal",
    rich_text_format_types: '["default"]',
    upload_id: params.uploadId,
    client_timestamp: String(timestamp),
    device: deviceBlock(context),
    composition_id: randomUUID(),
    app_attribution_android_namespace: "",
    media_transformation_info: pythonJsonDumps({
      width: String(width),
      height: String(height),
      x_transform: "0",
      y_transform: "0",
      zoom: "1.0",
      rotation: "0.0",
      background_coverage: "0.0"
    }),
    camera_entry_point: String(randomInt(25, 165)),
    extra: { source_width: width, source_height: height }
  };
}

export async function configurePhotoStory(
  params: { uploadId: string; size: MediaSize },
  context: IgRequestContext
): Promise<unknown> {
  const { width, height } = params.size;

  return igRequest(
    {
      path: "media/configure_to_story/",
      method: "POST",
      data: {
        text_metadata:
          '[{"font_size":40.0,"scale":1.0,"width":611.0,"height":169.0,' +
          '"x":0.51414347,"y":0.8487708,"rotation":0.0}]',
        ...storyBase(params, context),
        original_media_type: "photo",
        edits: {
          crop_original_size: [width, height],
          filter_type: 0,
          filter_strength: 1.0
        }
      }
    },
    context
  );
}

export async function configureVideoStory(
  params: { uploadId: string; size: MediaSize; durationMs: number },
  context: IgRequestContext
): Promise<unknown> {
  const durationSeconds = params.durationMs / 1000;

  const data = {
    ...storyBase(params, context),
    original_media_type: "video",
    filter_type: "0",
    date_time_original: dateTimeOriginal(),
    length: durationSeconds,
    clips: [{ length: durationSeconds, source_type: "4" }],
    audio_muted: false,
    poster_frame_index: 0
  };

  await delay(TRANSCODE_FIRST_WAIT_MS);

  for (let attempt = 0; attempt < TRANSCODE_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await igRequest({ path: "media/configure_to_story/", method: "POST", data }, context);
    } catch (error) {
      if (!isTranscodePending(error)) throw error;
      await delay(TRANSCODE_RETRY_WAIT_MS);
    }
  }

  throw new InstagramApiError({
    code: "TIMEOUT",
    status: 504,
    retryable: true,
    message: "動画の変換がInstagram側で完了しませんでした。しばらくしてから再度お試しください。"
  });
}

export type AlbumChild =
  | { kind: "photo"; uploadId: string; size: MediaSize }
  | { kind: "video"; uploadId: string; size: MediaSize; durationMs: number };

/**
 * Configure an album.
 *
 * The children were each uploaded separately; this is the only call that makes
 * them one post. Note that the child fields are JSON *strings* rather than
 * nested objects — the sidecar endpoint differs from every other configure call
 * in this respect, and sending real objects is rejected.
 */
export async function configureAlbum(
  params: { uploadId: string; caption: string; children: AlbumChild[] },
  context: IgRequestContext
): Promise<unknown> {
  const timezoneOffset = String(context.session.timezoneOffset);
  const device = deviceBlock(context);

  const children = params.children.map((child) => {
    const common = {
      source_type: "4",
      timezone_offset: timezoneOffset,
      device: pythonJsonDumps(device),
      upload_id: child.uploadId,
      extra: pythonJsonDumps({
        source_width: child.size.width,
        source_height: child.size.height
      })
    };

    if (child.kind === "photo") {
      return {
        ...common,
        edits: pythonJsonDumps({
          crop_original_size: [child.size.width, child.size.height],
          crop_center: [0.0, -0.0],
          crop_zoom: 1.0
        }),
        scene_capture_type: "",
        scene_type: null
      };
    }

    const durationSeconds = child.durationMs / 1000;
    return {
      ...common,
      clips: pythonJsonDumps([{ length: durationSeconds, source_type: "4" }]),
      length: durationSeconds,
      poster_frame_index: "0",
      filter_type: "0",
      video_result: "",
      date_time_original: dateTimeOriginal(),
      audio_muted: "false"
    };
  });

  return igRequest(
    {
      path: "media/configure_sidecar/",
      method: "POST",
      data: {
        timezone_offset: timezoneOffset,
        source_type: "4",
        creation_logger_session_id: context.session.device.clientSessionId,
        location: NO_LOCATION,
        caption: params.caption,
        client_sidecar_id: params.uploadId,
        upload_id: params.uploadId,
        suggested_venue_position: -1,
        device,
        is_suggested_venue: false,
        children_metadata: children
      }
    },
    context
  );
}

export const __testing = { dateTimeOriginal, deviceBlock, software, isTranscodePending };
