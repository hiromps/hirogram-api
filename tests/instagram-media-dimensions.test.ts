import { describe, expect, it } from "vitest";

import { InstagramApiError } from "../src/errors.js";
import { readImageDimensions, readVideoDimensions } from "../src/private/media/dimensions.js";

/**
 * `media/configure/` takes the width/height (and duration) on trust and returns
 * 200 for wrong values, producing a stretched or unplayable post rather than an
 * error. Nothing downstream catches a bad number, so the header parsing is
 * pinned here — including the fields that are easy to read off the wrong offset.
 *
 * Every fixture is assembled from bytes in this file: a checked-in binary would
 * hide which byte each assertion actually depends on.
 */

const UINT32_RANGE = 4_294_967_296;

function expectInvalidInput(run: () => unknown): void {
  expect(run).toThrow(InstagramApiError);
  try {
    run();
  } catch (error) {
    const apiError = error as InstagramApiError;
    expect(apiError.code).toBe("INVALID_INPUT");
    // Surfaced straight to a Japanese upload UI.
    expect(apiError.message).toMatch(/[ぁ-んァ-ン一-龠]/);
  }
}

// --- PNG ---------------------------------------------------------------

function buildPng(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8); // IHDR payload length
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

// --- JPEG --------------------------------------------------------------

function jpegSegment(marker: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = marker;
  header.writeUInt16BE(payload.length + 2, 2); // the length counts itself
  return Buffer.concat([header, payload]);
}

function sofPayload(width: number, height: number): Buffer {
  const payload = Buffer.alloc(5);
  payload[0] = 8; // sample precision
  payload.writeUInt16BE(height, 1); // height precedes width in a frame header
  payload.writeUInt16BE(width, 3);
  return payload;
}

function buildJpeg(...segments: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments, Buffer.from([0xff, 0xd9])]);
}

// --- MP4 ---------------------------------------------------------------

function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, payload]);
}

/** Size 1 plus a 64-bit largesize — how boxes above 4GiB are encoded. */
function largeBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(16);
  header.writeUInt32BE(1, 0);
  header.write(type, 4, "latin1");
  const size = payload.length + 16;
  header.writeUInt32BE(Math.floor(size / UINT32_RANGE), 8);
  header.writeUInt32BE(size % UINT32_RANGE, 12);
  return Buffer.concat([header, payload]);
}

function mvhdV0(timescale: number, duration: number): Buffer {
  const payload = Buffer.alloc(100);
  payload[0] = 0; // version
  payload.writeUInt32BE(timescale, 12);
  payload.writeUInt32BE(duration, 16);
  return box("mvhd", payload);
}

function mvhdV1(timescale: number, duration: number): Buffer {
  const payload = Buffer.alloc(112);
  payload[0] = 1; // version — pushes timescale/duration 8 bytes further out
  payload.writeUInt32BE(timescale, 20);
  payload.writeUInt32BE(Math.floor(duration / UINT32_RANGE), 24);
  payload.writeUInt32BE(duration % UINT32_RANGE, 28);
  return box("mvhd", payload);
}

function tkhd(width: number, height: number): Buffer {
  const payload = Buffer.alloc(84);
  payload[0] = 0;
  // 16.16 fixed point in the final two words of the payload.
  payload.writeUInt32BE(width * 65536, payload.length - 8);
  payload.writeUInt32BE(height * 65536, payload.length - 4);
  return box("tkhd", payload);
}

function trak(track: Buffer): Buffer {
  return box("trak", Buffer.concat([track, box("mdia", Buffer.alloc(0))]));
}

function buildMp4(movieHeader: Buffer, tracks: Buffer[], wrap: (type: string, payload: Buffer) => Buffer = box): Buffer {
  return Buffer.concat([
    box("ftyp", Buffer.from("isom", "latin1")),
    wrap("moov", Buffer.concat([movieHeader, ...tracks])),
    box("mdat", Buffer.alloc(16))
  ]);
}

describe("readImageDimensions", () => {
  it("reads a PNG IHDR", () => {
    expect(readImageDimensions(buildPng(1080, 1350))).toEqual({ width: 1080, height: 1350 });
  });

  it("finds SOF0 behind the metadata segments that normally precede it", () => {
    // Real camera JPEGs put JFIF/EXIF/comment blocks first, so the parser has to
    // walk segments rather than assume a fixed offset.
    const jpeg = buildJpeg(
      jpegSegment(0xe0, Buffer.from("JFIF\0\0\0\0\0\0", "latin1")),
      jpegSegment(0xe1, Buffer.alloc(64)),
      jpegSegment(0xfe, Buffer.from("comment", "latin1")),
      jpegSegment(0xc0, sofPayload(1920, 1080))
    );

    expect(readImageDimensions(jpeg)).toEqual({ width: 1920, height: 1080 });
  });

  it("does not mistake a DHT segment for a frame header", () => {
    // C4 sits inside the C0-CF range but is a Huffman table. Reading its payload
    // as a frame header would yield 0x8888 x 0x9999 instead of the real size.
    const dht = Buffer.alloc(32);
    dht[0] = 0x00;
    dht.writeUInt16BE(0x9999, 1);
    dht.writeUInt16BE(0x8888, 3);

    const jpeg = buildJpeg(jpegSegment(0xc4, dht), jpegSegment(0xc2, sofPayload(1200, 800)));

    expect(readImageDimensions(jpeg)).toEqual({ width: 1200, height: 800 });
  });

  it("skips C8 and CC, which are also not frame headers", () => {
    const jpeg = buildJpeg(
      jpegSegment(0xc8, Buffer.alloc(16, 0x7f)),
      jpegSegment(0xcc, Buffer.alloc(16, 0x7f)),
      jpegSegment(0xc1, sofPayload(640, 480))
    );

    expect(readImageDimensions(jpeg)).toEqual({ width: 640, height: 480 });
  });

  it("tolerates FF fill bytes between segments", () => {
    // Encoders may pad a marker with extra FFs; treating one as the marker code
    // derails the whole walk.
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      jpegSegment(0xe0, Buffer.alloc(8)),
      Buffer.from([0xff, 0xff, 0xff]),
      jpegSegment(0xc0, sofPayload(320, 240)),
      Buffer.from([0xff, 0xd9])
    ]);

    expect(readImageDimensions(jpeg)).toEqual({ width: 320, height: 240 });
  });

  it("rejects bytes that are neither JPEG nor PNG", () => {
    expectInvalidInput(() => readImageDimensions(Buffer.from("GIF89a and then some junk", "latin1")));
  });

  it("rejects an empty buffer", () => {
    expectInvalidInput(() => readImageDimensions(Buffer.alloc(0)));
  });

  it("rejects a PNG truncated before the height", () => {
    expectInvalidInput(() => readImageDimensions(buildPng(800, 600).subarray(0, 18)));
  });

  it("rejects a PNG whose first chunk is not IHDR", () => {
    const png = buildPng(800, 600);
    png.write("IDAT", 12, "latin1");
    expectInvalidInput(() => readImageDimensions(png));
  });

  it("rejects a JPEG that has no frame header at all", () => {
    expectInvalidInput(() => readImageDimensions(buildJpeg(jpegSegment(0xe0, Buffer.alloc(8)))));
  });

  it("rejects a JPEG truncated inside the frame header", () => {
    const jpeg = buildJpeg(jpegSegment(0xc0, sofPayload(1920, 1080)));
    expectInvalidInput(() => readImageDimensions(jpeg.subarray(0, jpeg.length - 5)));
  });

  it("rejects a JPEG whose segment length overruns the buffer", () => {
    // A length longer than the file would otherwise index past the end.
    const jpeg = buildJpeg(jpegSegment(0xe0, Buffer.alloc(8)), jpegSegment(0xc0, sofPayload(100, 100)));
    jpeg.writeUInt16BE(9000, 4);
    expectInvalidInput(() => readImageDimensions(jpeg));
  });

  it("rejects a JPEG reporting a zero dimension", () => {
    expectInvalidInput(() => readImageDimensions(buildJpeg(jpegSegment(0xc0, sofPayload(0, 1080)))));
  });
});

describe("readVideoDimensions", () => {
  it("reads a 32-bit mvhd duration and the track size", () => {
    const mp4 = buildMp4(mvhdV0(1000, 5000), [trak(tkhd(1080, 1920))]);

    expect(readVideoDimensions(mp4)).toEqual({ width: 1080, height: 1920, durationMs: 5000 });
  });

  it("reads a version 1 mvhd, where the duration is 64-bit", () => {
    // A nanosecond timescale pushes the duration past 2^32, so the high word has
    // to be included or the clip looks ~0.7s long instead of 5s.
    const duration = 5_000_000_000;
    expect(duration).toBeGreaterThan(UINT32_RANGE);

    const mp4 = buildMp4(mvhdV1(1_000_000_000, duration), [trak(tkhd(720, 1280))]);

    expect(readVideoDimensions(mp4)).toEqual({ width: 720, height: 1280, durationMs: 5000 });
  });

  it("skips an audio track and uses the first track with a visual size", () => {
    // Audio tkhd boxes are 0x0; taking the first trak blindly yields 0x0.
    const mp4 = buildMp4(mvhdV0(600, 3600), [trak(tkhd(0, 0)), trak(tkhd(640, 360))]);

    expect(readVideoDimensions(mp4)).toEqual({ width: 640, height: 360, durationMs: 6000 });
  });

  it("descends into a moov declared with a 64-bit largesize", () => {
    const mp4 = buildMp4(mvhdV0(30000, 60000), [trak(tkhd(1080, 1080))], largeBox);

    expect(readVideoDimensions(mp4)).toEqual({ width: 1080, height: 1080, durationMs: 2000 });
  });

  it("truncates the 16.16 fixed-point size to its integer part", () => {
    // Rotated tracks often carry a fractional width; Instagram wants whole pixels.
    const payload = Buffer.alloc(84);
    payload.writeUInt32BE(1080 * 65536 + 32768, payload.length - 8);
    payload.writeUInt32BE(1920 * 65536 + 32768, payload.length - 4);
    const mp4 = buildMp4(mvhdV0(1000, 1000), [trak(box("tkhd", payload))]);

    expect(readVideoDimensions(mp4)).toMatchObject({ width: 1080, height: 1920 });
  });

  it("handles a trailing box declared with size 0", () => {
    // Size 0 means "runs to the end of the file" and is legal for the last box.
    const trailing = Buffer.alloc(24);
    trailing.writeUInt32BE(0, 0);
    trailing.write("mdat", 4, "latin1");
    const mp4 = Buffer.concat([buildMp4(mvhdV0(1000, 2500), [trak(tkhd(500, 500))]), trailing]);

    expect(readVideoDimensions(mp4)).toEqual({ width: 500, height: 500, durationMs: 2500 });
  });

  it("rejects an empty buffer", () => {
    expectInvalidInput(() => readVideoDimensions(Buffer.alloc(0)));
  });

  it("rejects bytes that are not an ISO base media file", () => {
    expectInvalidInput(() => readVideoDimensions(Buffer.from("this is definitely not a video", "latin1")));
  });

  it("rejects a file with no mvhd", () => {
    expectInvalidInput(() => readVideoDimensions(Buffer.concat([box("ftyp", Buffer.from("isom", "latin1"))])));
  });

  it("rejects a moov whose declared size overruns the file", () => {
    const mp4 = buildMp4(mvhdV0(1000, 1000), [trak(tkhd(100, 100))]);
    mp4.writeUInt32BE(0x0fff_ffff, 12); // the moov box header follows the 12-byte ftyp
    expectInvalidInput(() => readVideoDimensions(mp4));
  });

  it("rejects a file truncated part way through moov", () => {
    const mp4 = buildMp4(mvhdV0(1000, 1000), [trak(tkhd(100, 100))]);
    expectInvalidInput(() => readVideoDimensions(mp4.subarray(0, 40)));
  });

  it("rejects an mvhd with a zero timescale rather than returning Infinity", () => {
    const mp4 = buildMp4(mvhdV0(0, 1000), [trak(tkhd(100, 100))]);
    expectInvalidInput(() => readVideoDimensions(mp4));
  });

  it("rejects a file whose only track is audio", () => {
    expectInvalidInput(() => readVideoDimensions(buildMp4(mvhdV0(1000, 1000), [trak(tkhd(0, 0))])));
  });

  it("rejects an mvhd truncated before its duration", () => {
    const short = Buffer.alloc(14); // version + flags + creation/modification only
    const mp4 = buildMp4(box("mvhd", short), [trak(tkhd(100, 100))]);
    expectInvalidInput(() => readVideoDimensions(mp4));
  });
});
