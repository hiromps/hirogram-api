import { igRequest, type IgRequestContext } from "./request.js";

/**
 * Read-only hashtag endpoints.
 *
 * Instagram's tag search returns an empty list often enough that callers
 * typically keep a fallback chain (tag search → combined search → treat the
 * keyword itself as a tag). These functions only supply the raw payloads;
 * building a fallback chain is left to the caller.
 */

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : {};
}

/** Dedicated tag search. Returns `{results: [{...tag}]}`. */
export async function searchTags(
  query: string,
  context: IgRequestContext,
  count = 30
): Promise<unknown> {
  return igRequest({ path: "tags/search/", query: { q: query, count } }, context);
}

/**
 * Combined search across users, tags and places.
 * Used as the fallback when tag search comes back empty.
 */
export async function topSearch(query: string, context: IgRequestContext): Promise<unknown> {
  return igRequest(
    { path: "fbsearch/topsearch_flat/", query: { query, context: "blended" } },
    context
  );
}

/**
 * Media for a tag.
 *
 * Instagram serves this from a sections endpoint that takes a POST even though
 * it only reads — the tab ("top" or "recent") travels in the body. The nested
 * sections are flattened to a plain media array so the caller sees the same
 * shape as any other media list.
 */
export async function getTagSections(
  name: string,
  context: IgRequestContext,
  options?: { tab?: "top" | "recent"; cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: `tags/${encodeURIComponent(name)}/sections/`,
      method: "POST",
      data: {
        supported_tabs: JSON.stringify([options?.tab ?? "top"]),
        include_persistent: "false",
        tab: options?.tab ?? "top",
        ...(options?.cursor ? { max_id: options.cursor } : {})
      }
    },
    context
  );

  const record = asRecord(payload);
  const sections = Array.isArray(record.sections) ? record.sections : [];

  const items: unknown[] = [];
  for (const section of sections) {
    const layout = asRecord(asRecord(section).layout_content);
    const medias = Array.isArray(layout.medias) ? layout.medias : [];

    for (const entry of medias) {
      const media = asRecord(entry).media;
      if (media) items.push(media);
    }
  }

  const cursor = record.next_max_id;

  return {
    ...record,
    items,
    next_cursor: typeof cursor === "string" && cursor ? cursor : null
  };
}

/** Clips (Reels) for a tag. */
export async function getTagClips(
  name: string,
  context: IgRequestContext,
  options?: { cursor?: string | null }
): Promise<Payload> {
  const payload = await igRequest(
    {
      path: "clips/tag/",
      method: "POST",
      data: {
        tag_name: name,
        ...(options?.cursor ? { max_id: options.cursor } : {})
      }
    },
    context
  );

  const record = asRecord(payload);
  const rawItems = Array.isArray(record.items) ? record.items : [];

  // Each entry wraps the media under `media`.
  const items = rawItems.map((entry) => asRecord(entry).media ?? entry);
  const cursor = record.paging_info && asRecord(record.paging_info).max_id;

  return {
    ...record,
    items,
    next_cursor: typeof cursor === "string" && cursor ? cursor : null
  };
}
