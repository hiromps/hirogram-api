import { describe, expect, it, vi } from "vitest";

// friendships.ts imports request.ts (the real HTTP layer), so only the
// transport is swapped out here. What is under test is purely "how success is
// read from the response".
vi.mock("../src/private/request.js", () => ({ igRequest: vi.fn() }));

const { isFriendshipApplied, readFriendship } = await import("../src/private/friendships.js");

/**
 * Pins the follow/unfollow success判定.
 *
 * Instagram can silently ignore a follow/unfollow from a restricted account
 * instead of erroring (HTTP 200 + {"status":"ok"} while
 * friendship_status.following never changes). Treating that as success would
 * record an action that never actually happened.
 */
describe("フォローの成否判定", () => {
  it("公開アカウント: following が立てば成功", () => {
    const r = readFriendship({ status: "ok", friendship_status: { following: true, outgoing_request: false } });
    expect(isFriendshipApplied("follow", r)).toBe(true);
  });

  it("非公開アカウント: outgoing_request(承認待ち)も成功", () => {
    const r = readFriendship({ status: "ok", friendship_status: { following: false, outgoing_request: true } });
    expect(isFriendshipApplied("follow", r)).toBe(true);
  });

  it("握り潰し: status:ok でも状態が変わっていなければ失敗", () => {
    const r = readFriendship({
      status: "ok",
      friendship_status: { following: false, outgoing_request: false, followed_by: false }
    });
    expect(r.parsed).toBe(true);
    expect(isFriendshipApplied("follow", r)).toBe(false);
  });

  it("friendship_status が無い応答は失敗扱い(成功と誤認しない)", () => {
    for (const payload of [{ status: "ok" }, {}, null, undefined, "ok", 42]) {
      const r = readFriendship(payload);
      expect(r.parsed).toBe(false);
      expect(isFriendshipApplied("follow", r)).toBe(false);
    }
  });

  it("真偽値以外は立っていないものとして扱う", () => {
    const r = readFriendship({ friendship_status: { following: "true", outgoing_request: 1 } });
    expect(isFriendshipApplied("follow", r)).toBe(false);
  });

  it("原因追跡のため生応答を保持する", () => {
    const payload = { status: "ok", friendship_status: { following: false, outgoing_request: false } };
    expect(readFriendship(payload).raw).toBe(payload);
  });
});

describe("アンフォローの成否判定", () => {
  it("following が下りていれば成功", () => {
    const r = readFriendship({ status: "ok", friendship_status: { following: false } });
    expect(isFriendshipApplied("unfollow", r)).toBe(true);
  });

  it("following が残っていれば失敗", () => {
    const r = readFriendship({ status: "ok", friendship_status: { following: true } });
    expect(isFriendshipApplied("unfollow", r)).toBe(false);
  });

  it("friendship_status が無ければ失敗扱い", () => {
    expect(isFriendshipApplied("unfollow", readFriendship({ status: "ok" }))).toBe(false);
  });
});
