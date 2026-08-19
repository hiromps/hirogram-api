import type { IgSessionState } from "../private/session.js";
import type { ChallengeStore, PendingChallenge, SessionStore } from "./types.js";

/**
 * In-memory reference implementations of {@link SessionStore} and
 * {@link ChallengeStore}.
 *
 * Useful for local development, tests, and short-lived scripts. State is lost
 * on process restart, so a real application should implement these interfaces
 * against durable storage instead (a database row, Redis, etc).
 */

export function createInMemorySessionStore(): SessionStore {
  const sessions = new Map<string, IgSessionState>();

  return {
    async load(accountKey) {
      return sessions.get(accountKey) ?? null;
    },
    async save(accountKey, state) {
      sessions.set(accountKey, state);
    }
  };
}

const CHALLENGE_TTL_MS = 15 * 60 * 1000;

type StoredChallenge = PendingChallenge & { expiresAt: number };

export function createInMemoryChallengeStore(): ChallengeStore {
  const challenges = new Map<string, StoredChallenge>();
  let nextId = 1;

  return {
    async create(params) {
      // One in-flight challenge per account: a new login attempt supersedes
      // any earlier one, and Instagram has already invalidated the old one.
      for (const [id, challenge] of challenges) {
        if (challenge.accountKey === params.accountKey) challenges.delete(id);
      }

      const id = String(nextId++);
      challenges.set(id, {
        id,
        accountKey: params.accountKey,
        username: params.username,
        challengePath: params.challengePath,
        session: params.session,
        context: params.context,
        expiresAt: Date.now() + CHALLENGE_TTL_MS
      });

      return id;
    },
    async load(accountKey, challengeId) {
      const challenge = challenges.get(challengeId);
      if (!challenge || challenge.accountKey !== accountKey) return null;

      if (challenge.expiresAt < Date.now()) {
        challenges.delete(challengeId);
        return null;
      }

      const { expiresAt: _expiresAt, ...pending } = challenge;
      return pending;
    },
    async updateSession(challengeId, session) {
      const challenge = challenges.get(challengeId);
      if (challenge) challenge.session = session;
    },
    async updateContext(challengeId, context) {
      const challenge = challenges.get(challengeId);
      if (challenge) challenge.context = context;
    },
    async delete(accountKey, challengeId) {
      const challenge = challenges.get(challengeId);
      if (challenge && challenge.accountKey === accountKey) challenges.delete(challengeId);
    }
  };
}
