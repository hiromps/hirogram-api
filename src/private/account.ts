import { InstagramApiError } from "../errors.js";
import { igRequest, type IgRequestContext } from "./request.js";

/**
 * The signed-in account itself, as opposed to the public profiles in users.ts.
 */

type Payload = Record<string, unknown>;

function asRecord(value: unknown): Payload {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Instagram still hands back `http://` links it saved years ago but its current
 * validator refuses them ("enter a valid website URL"), so echoing the stored
 * value back verbatim fails. Upgrading the scheme keeps the same destination —
 * every site Instagram links to redirects http to https anyway.
 */
function toSubmittableUrl(url: string): string {
  return url.startsWith("http://") ? `https://${url.slice("http://".length)}` : url;
}

export type CurrentAccount = {
  pk: string;
  username: string;
  fullName: string;
  biography: string;
  externalUrl: string | null;
  profilePicUrl: string | null;
};

export async function getCurrentUser(context: IgRequestContext): Promise<unknown> {
  return igRequest({ path: "accounts/current_user/", query: { edit: "true" } }, context);
}

/**
 * Merge the requested changes over the current profile.
 *
 * Instagram replaces the whole profile with whatever this call sends, so
 * posting only the changed field would blank out everything else.
 */
function buildEditProfilePayload(
  changes: { biography?: string; externalUrl?: string | null },
  user: Payload
): Record<string, string> {
  const data: Record<string, string> = {
    username: asText(user.username),
    gender: String(user.gender ?? 0),
    biography: changes.biography ?? asText(user.biography)
  };

  // Only carry over fields that actually have a value. Sending an empty string
  // is not a no-op: Instagram validates it and rejects the whole request
  // ("a valid website URL is required", "an email or verified phone is
  // required"), which is what an unconditional merge produced.
  //
  // `phone_number` comes back in E.164 form (+818061362479) and is only
  // accepted alongside its `country_code`; without it the number fails to
  // parse and Instagram reports the account as having neither email nor
  // phone. Professional accounts report the address as `public_email`.
  const optional: Record<string, unknown> = {
    first_name: user.full_name,
    // `||`, not `??`: the unused variant is present as an empty string rather
    // than absent, so nullish coalescing would never reach the fallback.
    email: asText(user.email) || asText(user.public_email),
    phone_number: asText(user.phone_number) || asText(user.contact_phone_number),
    country_code: user.country_code
  };

  for (const [key, value] of Object.entries(optional)) {
    // country_code arrives as a number; everything else as a string.
    const text = typeof value === "number" ? String(value) : asText(value);
    if (text) data[key] = text;
  }

  // Clearing the URL is a deliberate change, so an explicit empty value is
  // still sent; Instagram's own message explains it if it refuses.
  if (changes.externalUrl !== undefined) {
    data.external_url = toSubmittableUrl(changes.externalUrl ?? "");
  } else if (asText(user.external_url)) {
    data.external_url = toSubmittableUrl(asText(user.external_url));
  }

  return data;
}

/** Update the profile. Requires a confirmed email or verified phone on the account. */
export async function editProfile(
  changes: { biography?: string; externalUrl?: string | null },
  context: IgRequestContext
): Promise<CurrentAccount> {
  const current = await getCurrentUser(context);
  const user = asRecord(asRecord(current).user);
  const data = buildEditProfilePayload(changes, user);

  // Which fields survived the merge decides whether Instagram will accept the
  // request at all — it rejects the whole call when a required one is absent,
  // and the response shape is undocumented and differs by account type.
  console.error(`[hirogram-api] edit_profile 送信項目=${Object.keys(data).join(",")}`);

  const payload = await igRequest(
    { path: "accounts/edit_profile/", method: "POST", data },
    context
  );

  const updated = asRecord(asRecord(payload).user);

  return {
    pk: String(updated.pk ?? user.pk ?? ""),
    username: asText(updated.username) || asText(user.username),
    fullName: asText(updated.full_name),
    biography: asText(updated.biography),
    externalUrl: asText(updated.external_url) || null,
    profilePicUrl: asText(updated.profile_pic_url) || null
  };
}

export async function getCurrentAccount(context: IgRequestContext): Promise<CurrentAccount> {
  const payload = await getCurrentUser(context);
  const user = asRecord(asRecord(payload).user);

  const username = typeof user.username === "string" ? user.username : "";
  const pk = user.pk ?? user.pk_id ?? user.id;

  if (!username || pk === undefined || pk === null) {
    throw new InstagramApiError({
      code: "VERIFICATION_FAILED",
      status: 502,
      retryable: false
    });
  }

  return {
    pk: String(pk),
    username,
    fullName: typeof user.full_name === "string" ? user.full_name : "",
    biography: typeof user.biography === "string" ? user.biography : "",
    externalUrl: typeof user.external_url === "string" && user.external_url ? user.external_url : null,
    profilePicUrl:
      typeof user.profile_pic_url === "string" && user.profile_pic_url ? user.profile_pic_url : null
  };
}

export const __testing = { buildEditProfilePayload, toSubmittableUrl };
