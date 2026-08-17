import { describe, expect, it } from "vitest";
import { amountSchema, instagramUsernameSchema } from "../src/schemas.js";

describe("Instagram validation", () => {
  it("accepts a valid username", () => {
    expect(instagramUsernameSchema.parse("instagram.official_1")).toBe("instagram.official_1");
  });

  it("removes a leading at sign", () => {
    expect(instagramUsernameSchema.parse("@instagram")).toBe("instagram");
  });

  it("rejects empty username", () => {
    expect(() => instagramUsernameSchema.parse("   ")).toThrow();
  });

  it("rejects username longer than 30 characters", () => {
    expect(() => instagramUsernameSchema.parse("a".repeat(31))).toThrow();
  });

  it("rejects disallowed characters", () => {
    expect(() => instagramUsernameSchema.parse("bad/user")).toThrow();
  });

  it("accepts minimum amount", () => {
    expect(amountSchema.parse("1")).toBe(1);
  });

  it("accepts maximum amount", () => {
    expect(amountSchema.parse("24")).toBe(24);
  });

  it("rejects amount greater than 24", () => {
    expect(() => amountSchema.parse("25")).toThrow();
  });
});
