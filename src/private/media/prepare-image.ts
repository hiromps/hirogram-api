import sharp from "sharp";

import { InstagramApiError } from "../../errors.js";

/**
 * Convert an image into a shape Instagram's rupload endpoint will accept.
 *
 * **Instagram's rupload only accepts JPEG.** A PNG sent as-is does not fail
 * with a 4xx at upload time — it is accepted with a 200 and then fails at
 * `media/configure/` with `400 ProcessingFailedError` /
 * `"Image upload transcode non-retryable failure"`. aiograpi always converts
 * to JPEG before uploading; this mirrors that.
 *
 * Already-JPEG bytes are left untouched — re-encoding only loses quality.
 */

/** JPEG quality. Matches aiograpi's advertised image_compression value of 80. */
const JPEG_QUALITY = 80;

export type PreparedImage = { bytes: Buffer; contentType: string };

function isJpeg(contentType: string, bytes: Buffer): boolean {
  // The content-type header alone is not trustworthy (an upstream storage
  // layer's guess can be wrong), so the byte magic number is checked too.
  const magicIsJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return magicIsJpeg || contentType === "image/jpeg";
}

/**
 * Convert to JPEG if needed.
 *
 * Dimensions are left untouched: the caller reads width/height from the
 * pre-conversion bytes and declares them at the configure step, so resizing
 * here would make the declared value disagree with the actual file.
 */
export async function prepareImageForUpload(source: PreparedImage): Promise<PreparedImage> {
  // Treat empty bytes as a distinct failure. If a caller's own read step
  // failed silently, letting it surface here as "cannot convert" would make
  // the image itself look at fault and mislead debugging.
  if (source.bytes.length === 0) {
    throw new InstagramApiError({
      code: "INVALID_INPUT",
      status: 400,
      retryable: false,
      message: "画像ファイルが空です。アップロードし直してください。"
    });
  }

  if (isJpeg(source.contentType, source.bytes)) return source;

  try {
    const bytes = await sharp(source.bytes)
      // JPEG has no alpha channel; without flattening, transparent areas turn black.
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality: JPEG_QUALITY })
      .toBuffer();

    return { bytes, contentType: "image/jpeg" };
  } catch (error) {
    // The reason conversion failed (corrupt file / unsupported format) only
    // exists on sharp's side. Swallowing it leaves no trail in logs or the UI.
    console.error("[hirogram-api] 画像のJPEG変換に失敗:", error);

    throw new InstagramApiError({
      code: "INVALID_INPUT",
      status: 400,
      retryable: false,
      message: "画像を変換できませんでした。JPEGまたはPNGの画像を使用してください。"
    });
  }
}
