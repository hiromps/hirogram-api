import { describe, expect, it } from "vitest";

import { __testing as configureTesting } from "../src/private/media/configure.js";
import { __testing as ruploadTesting } from "../src/private/media/rupload.js";
import { __testing as uploadTesting } from "../src/private/media/upload.js";
import { generateUploadId } from "../src/private/media/rupload.js";
import { createSessionState } from "../src/private/session.js";
import { generateDeviceFingerprint } from "../src/private/device.js";
import type { IgRequestContext } from "../src/private/request.js";

const { dateTimeOriginal, deviceBlock, software, isTranscodePending } = configureTesting;
const { entityName, buildVideoRuploadParams, IMAGE_COMPRESSION } = ruploadTesting;
const { toUploadResult, isVideo } = uploadTesting;

/**
 * Publishing is two calls with no transaction between them, and Instagram
 * answers a malformed configure payload with the same opaque 400 it uses for
 * everything else. The details pinned here were transcribed from aiograpi and
 * cannot be re-derived from the code, so a change that looks like a tidy-up is
 * exactly what these guard against.
 */

function context(): IgRequestContext {
  return {
    session: createSessionState({
      device: generateDeviceFingerprint({ preset: "android", locale: "ja_JP" })
    })
  };
}

describe("upload identifiers", () => {
  it("gives every upload its own id and entity name", () => {
    // Instagram correlates the bytes with the configure call by upload_id;
    // a collision attaches one post's media to another.
    const names = new Set(Array.from({ length: 200 }, () => entityName("1700000000000")));
    expect(names.size).toBe(200);
  });

  it("prefixes the entity name with the upload id", () => {
    expect(entityName("1700000000000")).toMatch(/^1700000000000_0_\d{10}$/);
  });

  it("mints the upload id as epoch milliseconds", () => {
    expect(generateUploadId()).toMatch(/^\d{13}$/);
  });
});

describe("video rupload parameters", () => {
  const input = { uploadId: "1700000000000", userId: "62722062934", durationMs: 15_480, width: 1080, height: 1920 };

  it("shares the video with its own author", () => {
    // A photo sends an empty list here, a video does not — copying the photo
    // path leaves the upload unattributed.
    expect(buildVideoRuploadParams(input).xsharing_user_ids).toBe('["62722062934"]');
  });

  it("reports the duration in whole milliseconds", () => {
    expect(buildVideoRuploadParams({ ...input, durationMs: 15_480.9 }).upload_media_duration_ms).toBe(
      "15480"
    );
  });

  it("adds the cover-frame parameters only for a story", () => {
    // A story video is uploaded with a cover frame extracted and tagged for
    // overlays; a feed video sending those looks like a different surface.
    const story = buildVideoRuploadParams({ ...input, forStory: true });

    expect(story.extract_cover_frame).toBe("1");
    expect(story.content_tags).toBe("has-overlay");
    expect(story.for_album).toBe("1");

    expect(buildVideoRuploadParams(input)).not.toHaveProperty("extract_cover_frame");
    expect(buildVideoRuploadParams(input)).not.toHaveProperty("content_tags");
  });

  it("marks an album child as a sidecar", () => {
    // Without this the sidecar configure call rejects the child.
    expect(buildVideoRuploadParams({ ...input, isSidecar: true }).is_sidecar).toBe("1");
    expect(buildVideoRuploadParams(input)).not.toHaveProperty("is_sidecar");
  });

  it("keeps the retry context compact while spacing the rest", () => {
    // Upstream hardcodes retry_context as a compact literal but builds the
    // surrounding dict with json.dumps, which inserts spaces.
    expect(buildVideoRuploadParams(input).retry_context).toBe(
      '{"num_step_auto_retry":0,"num_reupload":0,"num_step_manual_retry":0}'
    );
    expect(IMAGE_COMPRESSION).toBe('{"lib_name": "moz", "lib_version": "3.1.m", "quality": "80"}');
  });
});

describe("configure payload fragments", () => {
  it("formats the capture timestamp the way a camera would", () => {
    // EXIF-style, not ISO-8601: Instagram reads this as the photo's own
    // metadata rather than as a request timestamp.
    const stamp = dateTimeOriginal(new Date(2026, 6, 27, 9, 5, 3));
    expect(stamp).toBe("20260727T090503.000Z");
  });

  it("pads every component of the timestamp", () => {
    expect(dateTimeOriginal(new Date(2026, 0, 1, 0, 0, 0))).toBe("20260101T000000.000Z");
  });

  it("describes the same device the request headers claim", () => {
    // A configure payload that disagrees with the User-Agent is a mismatch
    // Instagram can see.
    const ctx = context();
    const block = deviceBlock(ctx);

    expect(block.model).toBe(ctx.session.device.settings.model);
    expect(block.manufacturer).toBe(ctx.session.device.settings.manufacturer);
    expect(block).toHaveProperty("app_version");
    expect(block).toHaveProperty("version_code");
  });

  it("substitutes the device into the software string", () => {
    const ctx = context();
    const value = software(ctx);

    expect(value).toContain(ctx.session.device.settings.model);
    expect(value).toContain(ctx.session.device.settings.android_release);
    // An unsubstituted placeholder would be sent literally.
    expect(value).not.toContain("{");
  });
});

describe("transcode detection", () => {
  it("recognises the message that means the video is not ready", () => {
    // This is a wait-and-retry, not a failure; treating it as one loses the
    // upload that already succeeded.
    expect(isTranscodePending(new Error("Transcode not finished yet"))).toBe(true);
  });

  it("does not mistake other failures for it", () => {
    expect(isTranscodePending(new Error("メディアのアップロードに失敗しました"))).toBe(false);
    expect(isTranscodePending("Transcode not finished yet")).toBe(false);
    expect(isTranscodePending(null)).toBe(false);
  });
});

describe("configure response handling", () => {
  it("reads the media out of a feed response", () => {
    const result = toUploadResult(
      { media: { pk: 3123456789, code: "Cabc123" }, status: "ok" },
      "photo"
    );

    expect(result.id).toBe("3123456789");
    expect(result.code).toBe("Cabc123");
    expect(result.url).toBe("https://www.instagram.com/p/Cabc123/");
  });

  it("reads a response whose media is at the top level", () => {
    // Stories and albums have both shapes depending on the endpoint.
    expect(toUploadResult({ pk: "42", code: "Cxyz" }, "album").id).toBe("42");
  });

  it("has no permalink when Instagram returned no shortcode", () => {
    // A story has no /p/ page; inventing one would produce a dead link.
    const result = toUploadResult({ media: { pk: "42" } }, "photo");

    expect(result.code).toBeNull();
    expect(result.url).toBeUndefined();
  });

  it("refuses a response with no media id", () => {
    // The post may or may not exist; reporting success would lose it.
    expect(() => toUploadResult({ status: "ok" }, "photo")).toThrowError(/投稿ID/);
    expect(() => toUploadResult(null, "photo")).toThrowError(/投稿ID/);
  });
});

describe("media kind", () => {
  it("routes by content type", () => {
    expect(isVideo("video/mp4")).toBe(true);
    expect(isVideo("image/jpeg")).toBe(false);
    // An unknown type is treated as an image; the dimension parser rejects it
    // if it is not one, rather than uploading it down the wrong path.
    expect(isVideo("")).toBe(false);
  });
});
