/**
 * Video duration limit for a feed/story upload, and the human-readable
 * formatter used in the resulting error message.
 *
 * 180 seconds matches Instagram's Reels-era feed video limit for most
 * accounts; some accounts/features only accept up to 90 seconds, so a
 * successful `readVideoDimensions` check here does not guarantee Instagram's
 * `media/configure/` step will accept the file too.
 */
export const MAX_VIDEO_DURATION_SECONDS = 180;

/** e.g. "1分32秒" — used to show the actual length in an error message. */
export function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return minutes > 0 ? `${minutes}分${rest}秒` : `${rest}秒`;
}
