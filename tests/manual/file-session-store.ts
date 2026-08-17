import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { IgSessionState } from "../../src/private/session.js";
import type { SessionStore } from "../../src/stores/types.js";

/**
 * A JSON-file-backed SessionStore for the manual scripts only.
 *
 * `login:test` and `smoke` run as separate processes, so the in-memory
 * reference store (`hirogram-api/stores/memory`) cannot hand a session from
 * one to the other — this exists only to bridge that gap locally. A real
 * application should implement `SessionStore` against its own database.
 */
export function createFileSessionStore(dir = path.join(process.cwd(), ".manual-sessions")): SessionStore {
  const fileFor = (accountKey: string) => path.join(dir, `${accountKey}.json`);

  return {
    async load(accountKey) {
      try {
        const raw = await readFile(fileFor(accountKey), "utf8");
        return JSON.parse(raw) as IgSessionState;
      } catch {
        return null;
      }
    },
    async save(accountKey, state) {
      await mkdir(dir, { recursive: true });
      await writeFile(fileFor(accountKey), JSON.stringify(state, null, 2), "utf8");
    }
  };
}
