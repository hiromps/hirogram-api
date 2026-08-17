import type { DirectMessage } from "./types.js";

/**
 * Pure helper for deciding DM display order.
 *
 * Sorting on every render would push a message with an unreadable timestamp
 * to the front (treating it as oldest), so the order should be decided once at
 * ingestion and kept stable afterward.
 */

/** A message's time in milliseconds. NaN if unreadable. */
export function messageTime(msg: DirectMessage): number {
  if (!msg.timestamp) return Number.NaN;

  const parsed = new Date(msg.timestamp).getTime();
  if (!Number.isNaN(parsed)) return parsed;

  // Fallback for an epoch value (string) that mappers.ts's isoDateValue
  // could not convert to ISO and passed through as-is.
  const numeric = Number(msg.timestamp);
  if (!Number.isFinite(numeric)) return Number.NaN;
  if (numeric > 1e14) return Math.floor(numeric / 1000); // microseconds
  if (numeric > 1e11) return numeric; // milliseconds
  return numeric * 1000; // seconds
}

/**
 * Order oldest-first (newest last).
 *
 * Upstream returns newest-first, so this reverses that as a baseline. It then
 * sorts by timestamp only if every message's time is readable — one unreadable
 * entry means there is no shared basis for comparison, so the reversed order is
 * kept as-is rather than producing a worse ordering.
 */
export function toChronological(messages: DirectMessage[]): DirectMessage[] {
  const entries = [...messages].reverse().map((msg, index) => ({ msg, index, time: messageTime(msg) }));
  if (entries.some((entry) => Number.isNaN(entry.time))) return entries.map((entry) => entry.msg);

  entries.sort((a, b) => (a.time - b.time) || (a.index - b.index));
  return entries.map((entry) => entry.msg);
}
