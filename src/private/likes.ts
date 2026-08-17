import { igRequest, type IgRequestContext } from "./request.js";

/**
 * Like and unlike.
 *
 * The field set follows the publicly documented instagrapi/aiograpi
 * `media_like`/`media_unlike` implementation. `container_module` and
 * `feed_position` claim the like came from scrolling a feed; a real client
 * never likes a post it has not first been shown in one, and an unexplained
 * origin is automation-detection material.
 */

export async function likeMedia(mediaId: string, context: IgRequestContext): Promise<unknown> {
  return igRequest(
    {
      path: `media/${encodeURIComponent(mediaId)}/like/`,
      method: "POST",
      data: {
        media_id: mediaId,
        inventory_source: "media_or_ad",
        radio_type: "wifi-none",
        is_carousel_bumped_post: "false",
        container_module: "feed_timeline",
        feed_position: "0"
      }
    },
    context
  );
}

export async function unlikeMedia(mediaId: string, context: IgRequestContext): Promise<unknown> {
  return igRequest(
    {
      path: `media/${encodeURIComponent(mediaId)}/unlike/`,
      method: "POST",
      data: {
        media_id: mediaId,
        radio_type: "wifi-none",
        container_module: "feed_timeline"
      }
    },
    context
  );
}
