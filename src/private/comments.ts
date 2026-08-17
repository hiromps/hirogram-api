import { igRequest, type IgRequestContext } from "./request.js";

/**
 * Post a comment or a reply.
 *
 * The same endpoint handles both; a reply just adds `replied_to_comment_id`
 * to the payload.
 */

export async function postComment(
  mediaId: string,
  text: string,
  context: IgRequestContext,
  replyToCommentPk?: string
): Promise<unknown> {
  return igRequest(
    {
      path: `media/${encodeURIComponent(mediaId)}/comment/`,
      method: "POST",
      data: {
        comment_text: text,
        ...(replyToCommentPk ? { replied_to_comment_id: replyToCommentPk } : {})
      }
    },
    context
  );
}
