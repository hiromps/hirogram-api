/**
 * IANA zone name to a UTC offset in seconds, which is what Instagram expects.
 */
export function timezoneToOffsetSeconds(timezone: string | null | undefined): number {
  if (!timezone) return 32400; // Asia/Tokyo

  try {
    const now = new Date();
    const local = new Date(now.toLocaleString("en-US", { timeZone: timezone }));
    const utc = new Date(now.toLocaleString("en-US", { timeZone: "UTC" }));
    return Math.round(((local.getTime() - utc.getTime()) / 60000) * 60);
  } catch {
    return 32400; // Asia/Tokyo
  }
}
