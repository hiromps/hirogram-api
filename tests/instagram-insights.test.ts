import { describe, expect, it } from "vitest";

import { __testing } from "../src/private/insights.js";
import { mapMediaInsights } from "../src/mappers.js";
import { pythonJsonDumps, pythonJsonDumpsCompact } from "../src/private/signature.js";

const { dig, graphqlBody, ACCOUNT_DOC_ID, POST_GRID_DOC_ID, MEDIA_DOC_ID } = __testing;

/**
 * Insights go through ads/graphql, where the query is selected by an opaque
 * server-side `doc_id` rather than by a path. A wrong id does not return a
 * subtly different result — it returns none — and the response is buried under
 * an envelope that differs per surface. Both are pinned here because neither
 * can be inferred from the code.
 */

describe("pythonJsonDumpsCompact", () => {
  it("omits the spaces the default serializer emits", () => {
    // The result is a value *inside* the signed body, so its exact bytes reach
    // Instagram rather than being re-serialized.
    const value = { access_token: "", id: "42" };

    expect(pythonJsonDumpsCompact(value)).toBe('{"access_token":"","id":"42"}');
    expect(pythonJsonDumps(value)).toBe('{"access_token": "", "id": "42"}');
  });

  it("compacts nested structures too", () => {
    expect(pythonJsonDumpsCompact({ a: [1, 2], b: { c: true } })).toBe('{"a":[1,2],"b":{"c":true}}');
  });

  it("still escapes non-ASCII", () => {
    expect(pythonJsonDumpsCompact({ t: "あ" })).toBe('{"t":"\\u3042"}');
  });
});

describe("graphqlBody", () => {
  it("nests the query parameters as a compact JSON string", () => {
    // A nested object here would be serialized with the outer body's spacing
    // and rejected; Instagram expects a string.
    const body = graphqlBody("account", ACCOUNT_DOC_ID, { id: "42" });

    expect(body.query_params).toBe('{"id":"42"}');
    expect(typeof body.query_params).toBe("string");
  });

  it("sends the policy fields upstream sends", () => {
    const body = graphqlBody("account", ACCOUNT_DOC_ID, {});

    expect(body.surface).toBe("account");
    expect(body.locale).toBe("en_US");
    expect(body.vc_policy).toBe("insights_policy");
    // Booleans, not the strings a form body would carry.
    expect(body.strip_nulls).toBe(false);
    expect(body.strip_defaults).toBe(false);
  });

  it("uses a distinct document per surface", () => {
    // Swapping these silently asks for the wrong query.
    expect(ACCOUNT_DOC_ID).toBe(2449243051851783);
    expect(POST_GRID_DOC_ID).toBe(2345520318892697);
    expect(MEDIA_DOC_ID).toBe(3221905377882880);
    expect(ACCOUNT_DOC_ID).not.toBe(POST_GRID_DOC_ID);
    expect(MEDIA_DOC_ID).not.toBe(POST_GRID_DOC_ID);
  });
});

describe("mapMediaInsights", () => {
  // A reduced fixture shaped like the real instagram_post_by_igid response.
  const fixture = {
    instagram_media_id: "3609000000000000000_123",
    instagram_media_type: "IMAGE",
    creation_time: 1753000000,
    like_count: 120,
    comment_count: 8,
    save_count: 30,
    image: { uri: "https://example.com/p.jpg" },
    inline_insights_node: {
      state: "AVAILABLE",
      metrics: {
        reach: { value: 2400, follow_status: { followers: 1500, non_followers: 900 } },
        impressions: {
          value: 3100,
          surfaces: [
            { name: "HOME", value: 2000 },
            { name: "EXPLORE", value: 700 }
          ]
        },
        share_count: { post: { value: 12 }, tray: { value: 3 } },
        owner_profile_views_count: 85,
        owner_account_follows_count: 6,
        profile_actions: { actions: [{ name: "BIO_LINK_CLICKED", value: 4 }] }
      }
    }
  };

  it("maps the headline numbers the in-app insights sheet shows", () => {
    const result = mapMediaInsights(fixture);

    expect(result.mediaId).toBe("3609000000000000000_123");
    expect(result.likeCount).toBe(120);
    expect(result.saveCount).toBe(30);
    // Share count is the post+tray sum.
    expect(result.shareCount).toBe(15);
    expect(result.reach).toBe(2400);
    expect(result.reachFollowers).toBe(1500);
    expect(result.reachNonFollowers).toBe(900);
    expect(result.impressions).toBe(3100);
    expect(result.impressionSurfaces).toEqual([
      { name: "HOME", value: 2000 },
      { name: "EXPLORE", value: 700 }
    ]);
    expect(result.profileVisits).toBe(85);
    expect(result.follows).toBe(6);
    expect(result.profileActions).toEqual([{ name: "BIO_LINK_CLICKED", value: 4 }]);
    expect(result.state).toBe("AVAILABLE");
  });

  describe("caption", () => {
    // The caption is included when this face returns it, which is not always.
    // **Missing does not mean fetch it** — an extra call just for the caption
    // would double the ads/graphql call volume per post.
    it("is null when the field is absent", () => {
      expect(mapMediaInsights(fixture).caption).toBeNull();
    });

    it("is read as-is when returned as a plain string", () => {
      const result = mapMediaInsights({ ...fixture, caption: "  今日のランチ  " });
      expect(result.caption).toBe("今日のランチ");
    });

    it("is read from a { text } shape", () => {
      const result = mapMediaInsights({ ...fixture, caption: { text: "本文です" } });
      expect(result.caption).toBe("本文です");
    });

    it("falls back to null on an empty string (never an empty caption)", () => {
      expect(mapMediaInsights({ ...fixture, caption: "   " }).caption).toBeNull();
      expect(mapMediaInsights({ ...fixture, caption: { text: "" } }).caption).toBeNull();
    });
  });

  describe("hashtag-driven impressions", () => {
    // Shape observed on a reel response. This is one traffic source among
    // several, but arrives on a separate node from impressions.surfaces so it
    // is tracked individually.
    it("reads impressions and hashtag count from hashtags_impressions", () => {
      const result = mapMediaInsights({
        ...fixture,
        inline_insights_node: {
          ...fixture.inline_insights_node,
          metrics: {
            ...fixture.inline_insights_node.metrics,
            hashtags_impressions: { organic: { value: 1200 }, hashtags: { count: 4 } }
          }
        }
      });

      expect(result.hashtagImpressions).toBe(1200);
      expect(result.hashtagCount).toBe(4);
    });

    it("is null rather than 0 when the node is absent", () => {
      const result = mapMediaInsights(fixture);
      expect(result.hashtagImpressions).toBeNull();
      expect(result.hashtagCount).toBeNull();
    });
  });

  it("flattens every numeric leaf so renamed metrics still reach the caller", () => {
    const result = mapMediaInsights(fixture);

    // Reaches the caller through metrics flattening even without a dedicated field.
    expect(result.metrics["metrics.reach.value"]).toBe(2400);
    expect(result.metrics["metrics.reach.follow_status.followers"]).toBe(1500);
    expect(result.metrics["metrics.impressions.surfaces.HOME.value"]).toBe(2000);
    expect(result.metrics["metrics.share_count.tray.value"]).toBe(3);
  });

  it("handles the nodes-wrapped shapes the live response actually uses", () => {
    // Shape observed on a real response: tray is unnamed nodes, post is
    // value+nodes, profile_actions is actions.{value,nodes}, follow_status is
    // a nodes array.
    const live = {
      instagram_media_id: "3938911400763553760",
      like_count: 1154,
      inline_insights_node: {
        state: "AVAILABLE",
        metrics: {
          share_count: {
            post: { value: 0, nodes: [{ name: "TO_CREATOR", value: 0 }] },
            tray: { nodes: [{ value: 100 }, { value: 2 }] }
          },
          reach: {
            value: 76336,
            follow_status: { nodes: [{ name: "NON_FOLLOWER", value: 900 }] }
          },
          impressions: {
            value: 79271,
            surfaces: { nodes: [{ name: "FEED", value: 26419 }] }
          },
          profile_actions: {
            actions: { value: 4, nodes: [{ name: "BIO_LINK_CLICKED", value: 4 }] }
          }
        }
      }
    };

    const result = mapMediaInsights(live);

    // tray has no direct value, so it sums nodes (100+2); post has a direct value (0).
    expect(result.shareCount).toBe(102);
    expect(result.reachNonFollowers).toBe(900);
    expect(result.reachFollowers).toBeNull();
    expect(result.impressionSurfaces).toEqual([{ name: "FEED", value: 26419 }]);
    expect(result.profileActions).toEqual([{ name: "BIO_LINK_CLICKED", value: 4 }]);
  });

  it("survives a response with the insights node missing entirely", () => {
    const result = mapMediaInsights({ instagram_media_id: "1", like_count: 5 });

    expect(result.likeCount).toBe(5);
    expect(result.reach).toBe(0);
    expect(result.reachFollowers).toBeNull();
    expect(result.state).toBeNull();
    expect(result.metrics).toEqual({});
  });
});

describe("response envelope", () => {
  const response = {
    data: {
      shadow_instagram_user: {
        business_manager: { followers_unit: { follower_count: 3003 } }
      }
    }
  };

  it("reaches the business_manager object", () => {
    expect(dig(response, "data", "shadow_instagram_user", "business_manager")).toEqual({
      followers_unit: { follower_count: 3003 }
    });
  });

  it("returns null rather than throwing when the envelope is missing a level", () => {
    // A personal account gets a null business_manager instead of an error, and
    // Instagram has moved this envelope before.
    expect(dig(response, "data", "nope", "business_manager")).toBeNull();
    expect(dig({ data: { shadow_instagram_user: null } }, "data", "shadow_instagram_user", "x")).toBeNull();
    expect(dig(null, "data")).toBeNull();
    expect(dig("not an object", "data")).toBeNull();
  });

  it("does not walk into an array as if it were an object", () => {
    expect(dig({ data: [1, 2] }, "data", "0")).toBeNull();
  });
});
