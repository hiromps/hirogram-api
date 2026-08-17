import { InstagramApiError } from "../../errors.js";

/**
 * Pixel dimensions read straight out of the uploaded bytes.
 *
 * `media/configure/` and `media/configure_to_story/` reject an upload whose
 * declared width/height disagree with the file, and this package has no image
 * decoding library, so the handful of header fields that carry the dimensions
 * are parsed by hand here.
 *
 * Only the container headers are read — never the pixel/frame data — so cost is
 * independent of file size.
 */

export type MediaDimensions = { width: number; height: number };
export type VideoDimensions = MediaDimensions & { durationMs: number };

function invalidInput(message: string): InstagramApiError {
  return new InstagramApiError({ code: "INVALID_INPUT", status: 400, retryable: false, message });
}

const IMAGE_UNSUPPORTED = "画像の形式を判別できませんでした。JPEGまたはPNGの画像をアップロードしてください。";
const IMAGE_BROKEN = "画像ファイルが破損しているか、データが途中で切れています。";
const VIDEO_UNSUPPORTED = "動画の形式を判別できませんでした。MP4またはMOVの動画をアップロードしてください。";
const VIDEO_BROKEN = "動画ファイルが破損しているか、データが途中で切れています。";

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Signature (8) + chunk length (4) + "IHDR" (4) + width (4) + height (4). */
const PNG_HEADER_BYTES = 24;

function isPng(bytes: Buffer): boolean {
  return bytes.length >= PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

function readPngDimensions(bytes: Buffer): MediaDimensions {
  if (bytes.length < PNG_HEADER_BYTES) {
    throw invalidInput(IMAGE_BROKEN);
  }

  // The PNG spec requires IHDR to be the very first chunk. Anything else means
  // the signature matched but the file is not actually a usable PNG.
  if (bytes.toString("latin1", 12, 16) !== "IHDR") {
    throw invalidInput(IMAGE_BROKEN);
  }

  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);

  if (width === 0 || height === 0) {
    throw invalidInput(IMAGE_BROKEN);
  }

  return { width, height };
}

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

/**
 * The SOFn markers that carry a frame header. C4 (DHT), C8 (JPG) and CC (DAC)
 * sit inside the same C0-CF range but are ordinary segments — treating one of
 * them as a frame header yields Huffman table bytes as the image size.
 */
function isStartOfFrame(marker: number): boolean {
  if (marker < 0xc0 || marker > 0xcf) return false;
  return marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** Markers that carry no length field and no payload. */
function isStandalone(marker: number): boolean {
  // TEM, RST0-RST7 and SOI. EOI is handled separately as a terminator.
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xd8;
}

function isJpeg(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

function readJpegDimensions(bytes: Buffer): MediaDimensions {
  let offset = 2; // past SOI

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      // Segments are back to back; landing on a non-FF byte means the previous
      // length was wrong, so nothing after this point can be trusted.
      throw invalidInput(IMAGE_BROKEN);
    }

    // A marker may be padded with any number of extra FF fill bytes.
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }

    if (offset >= bytes.length) {
      throw invalidInput(IMAGE_BROKEN);
    }

    const marker = bytes[offset];
    offset += 1;

    if (marker === 0x00) {
      // FF 00 is a stuffed byte inside entropy-coded data, never a marker.
      throw invalidInput(IMAGE_BROKEN);
    }

    if (isStandalone(marker)) continue;

    // SOS starts the entropy-coded scan and EOI ends the image; a frame header
    // that has not appeared by now never will.
    if (marker === 0xda || marker === 0xd9) break;

    if (offset + 2 > bytes.length) {
      throw invalidInput(IMAGE_BROKEN);
    }

    // The length counts itself, so a segment spans exactly `length` bytes here.
    const length = bytes.readUInt16BE(offset);

    if (length < 2) {
      throw invalidInput(IMAGE_BROKEN);
    }

    if (isStartOfFrame(marker)) {
      // length(2) + precision(1) + height(2) + width(2)
      if (length < 7 || offset + 7 > bytes.length) {
        throw invalidInput(IMAGE_BROKEN);
      }

      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);

      if (width === 0 || height === 0) {
        throw invalidInput(IMAGE_BROKEN);
      }

      return { width, height };
    }

    offset += length;

    if (offset > bytes.length) {
      throw invalidInput(IMAGE_BROKEN);
    }
  }

  throw invalidInput(IMAGE_BROKEN);
}

/** JPEG and PNG. Throws InstagramApiError if the bytes are neither or are truncated. */
export function readImageDimensions(bytes: Buffer): MediaDimensions {
  if (isPng(bytes)) return readPngDimensions(bytes);
  if (isJpeg(bytes)) return readJpegDimensions(bytes);
  throw invalidInput(IMAGE_UNSUPPORTED);
}

// ---------------------------------------------------------------------------
// MP4 / MOV (ISO base media file format)
// ---------------------------------------------------------------------------

type IsoBox = {
  type: string;
  payloadStart: number;
  payloadEnd: number;
};

/** Boxes that hold other boxes rather than fields; everything else is a leaf. */
const CONTAINER_TYPES = new Set(["moov", "trak", "mdia"]);

/**
 * Nesting is bounded so a hand-crafted file that declares `moov` inside `moov`
 * forever cannot blow the stack.
 */
const MAX_BOX_DEPTH = 32;

const UINT32_RANGE = 4_294_967_296;

function readUint64BE(bytes: Buffer, offset: number): number {
  const high = bytes.readUInt32BE(offset);
  const low = bytes.readUInt32BE(offset + 4);
  const value = high * UINT32_RANGE + low;

  // Beyond 2^53 the value silently loses precision, so refuse it outright.
  if (!Number.isSafeInteger(value)) {
    throw invalidInput(VIDEO_BROKEN);
  }

  return value;
}

/** Parse one level of sibling boxes spanning [start, end). */
function parseBoxLevel(bytes: Buffer, start: number, end: number): IsoBox[] {
  const boxes: IsoBox[] = [];
  let offset = start;

  // A trailing run shorter than a box header is padding, not a box.
  while (offset + 8 <= end) {
    const declaredSize = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);

    let headerSize = 8;
    let size = declaredSize;

    if (declaredSize === 1) {
      // Size 1 means the real size is a 64-bit largesize after the type.
      if (offset + 16 > end) {
        throw invalidInput(VIDEO_BROKEN);
      }
      size = readUint64BE(bytes, offset + 8);
      headerSize = 16;
    } else if (declaredSize === 0) {
      // Size 0 means the box runs to the end of its enclosing range.
      size = end - offset;
    }

    if (size < headerSize) {
      throw invalidInput(VIDEO_BROKEN);
    }

    const boxEnd = offset + size;

    if (boxEnd > end) {
      throw invalidInput(VIDEO_BROKEN);
    }

    boxes.push({ type, payloadStart: offset + headerSize, payloadEnd: boxEnd });
    offset = boxEnd;
  }

  return boxes;
}

type IsoHeaders = { movieHeader?: IsoBox; trackHeaders: IsoBox[] };

function collectHeaderBoxes(bytes: Buffer, start: number, end: number, found: IsoHeaders, depth: number): void {
  if (depth > MAX_BOX_DEPTH) {
    throw invalidInput(VIDEO_BROKEN);
  }

  for (const box of parseBoxLevel(bytes, start, end)) {
    if (box.type === "mvhd") {
      found.movieHeader ??= box;
    } else if (box.type === "tkhd") {
      found.trackHeaders.push(box);
    } else if (CONTAINER_TYPES.has(box.type)) {
      collectHeaderBoxes(bytes, box.payloadStart, box.payloadEnd, found, depth + 1);
    }
  }
}

function readDurationMs(bytes: Buffer, box: IsoBox): number {
  const { payloadStart, payloadEnd } = box;

  if (payloadStart >= payloadEnd) {
    throw invalidInput(VIDEO_BROKEN);
  }

  const version = bytes[payloadStart];
  let timescale: number;
  let duration: number;

  if (version === 1) {
    // version(1) flags(3) creation(8) modification(8) timescale(4) duration(8)
    if (payloadStart + 32 > payloadEnd) {
      throw invalidInput(VIDEO_BROKEN);
    }
    timescale = bytes.readUInt32BE(payloadStart + 20);
    duration = readUint64BE(bytes, payloadStart + 24);
  } else if (version === 0) {
    // version(1) flags(3) creation(4) modification(4) timescale(4) duration(4)
    if (payloadStart + 20 > payloadEnd) {
      throw invalidInput(VIDEO_BROKEN);
    }
    timescale = bytes.readUInt32BE(payloadStart + 12);
    duration = bytes.readUInt32BE(payloadStart + 16);
  } else {
    throw invalidInput(VIDEO_BROKEN);
  }

  // A zero timescale would make the division produce Infinity or NaN.
  if (timescale === 0) {
    throw invalidInput(VIDEO_BROKEN);
  }

  const durationMs = Math.round((duration / timescale) * 1000);

  if (!Number.isFinite(durationMs)) {
    throw invalidInput(VIDEO_BROKEN);
  }

  return durationMs;
}

/**
 * tkhd grew a matrix and other fields between versions, but width/height have
 * always been the final two 16.16 fixed-point values, so read from the end.
 */
function readTrackDimensions(bytes: Buffer, box: IsoBox): MediaDimensions | null {
  const { payloadStart, payloadEnd } = box;

  if (payloadEnd - payloadStart < 8) {
    throw invalidInput(VIDEO_BROKEN);
  }

  const width = Math.floor(bytes.readUInt32BE(payloadEnd - 8) / 65536);
  const height = Math.floor(bytes.readUInt32BE(payloadEnd - 4) / 65536);

  // Audio (and timed-text) tracks carry a tkhd with no visual size.
  if (width === 0 || height === 0) return null;

  return { width, height };
}

/** MP4/MOV (ISO base media). Throws InstagramApiError if unparseable. */
export function readVideoDimensions(bytes: Buffer): VideoDimensions {
  const found: IsoHeaders = { trackHeaders: [] };
  collectHeaderBoxes(bytes, 0, bytes.length, found, 0);

  if (!found.movieHeader) {
    throw invalidInput(VIDEO_UNSUPPORTED);
  }

  const durationMs = readDurationMs(bytes, found.movieHeader);

  for (const trackHeader of found.trackHeaders) {
    const dimensions = readTrackDimensions(bytes, trackHeader);
    if (dimensions) {
      return { ...dimensions, durationMs };
    }
  }

  // Every track was audio-only, so there is nothing Instagram could display.
  throw invalidInput(VIDEO_UNSUPPORTED);
}
