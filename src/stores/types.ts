import type { IgSessionState } from "../private/session.js";

/**
 * Pluggable session persistence.
 *
 * Instagram rotates credentials on ordinary responses (a refreshed bearer
 * token, a new www-claim), so a session is read-modify-write on nearly every
 * request rather than write-once at login. Implement this against whatever
 * storage your application already has (a database row, Redis, a file) —
 * see `hirogram-api/stores/memory` for a minimal in-memory reference
 * implementation.
 */
export interface SessionStore {
  /** Return the stored session for this account, or null if none exists yet. */
  load(accountKey: string): Promise<IgSessionState | null>;
  /** Persist a session update. */
  save(accountKey: string, state: IgSessionState): Promise<void>;
}

export type PendingChallengeContext = {
  proxy?: string | null;
  devicePreset?: "android" | "ios";
  language?: string;
  timezone?: string;
};

export type PendingChallenge = {
  id: string;
  accountKey: string;
  username: string;
  challengePath: string;
  session: IgSessionState;
  context: PendingChallengeContext;
};

/**
 * Pluggable storage for an in-flight login verification challenge.
 *
 * The challenge flow spans multiple requests — start, send code, submit code —
 * with the user reading their email or SMS in between, so the login attempt's
 * session has to be persisted rather than held in memory between those calls.
 * It must be the *same* session throughout: Instagram binds the challenge to
 * the device that triggered it.
 *
 * The stored row contains live credentials and should be treated with the
 * same care as {@link SessionStore}.
 */
export interface ChallengeStore {
  /**
   * Create a pending challenge, superseding any earlier one for this account
   * (a new login attempt invalidates whatever challenge came before it, since
   * Instagram has already invalidated the old one too). Returns the new
   * challenge's id.
   */
  create(params: {
    accountKey: string;
    username: string;
    challengePath: string;
    session: IgSessionState;
    context: PendingChallengeContext;
  }): Promise<string>;
  /**
   * Load a pending challenge. Return null both when it does not exist and
   * when it has expired — expiry policy is the store's responsibility.
   */
  load(accountKey: string, challengeId: string): Promise<PendingChallenge | null>;
  /** Persist session changes Instagram made during the challenge. */
  updateSession(challengeId: string, session: IgSessionState): Promise<void>;
  delete(accountKey: string, challengeId: string): Promise<void>;
}
