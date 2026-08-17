import { z } from "zod";

export const instagramUsernameSchema = z
  .string()
  .trim()
  .transform((value) => (value.startsWith("@") ? value.slice(1) : value))
  .pipe(
    z
      .string()
      .min(1, "ユーザー名を入力してください。")
      .max(30, "ユーザー名は30文字以内で入力してください。")
      .regex(/^[A-Za-z0-9._]+$/, "ユーザー名には英数字、ピリオド、アンダースコアのみ使用できます。")
  );

export const amountSchema = z.coerce.number().int().min(1).max(24).default(12);

export const profileQuerySchema = z.object({
  username: instagramUsernameSchema
});

export const postsQuerySchema = z.object({
  username: instagramUsernameSchema,
  amount: amountSchema
});

export const biographySchema = z
  .string()
  .max(150, "自己紹介は150文字以内で入力してください。");

export const externalUrlSchema = z
  .string()
  .url("有効なURLを入力してください。")
  .max(2048, "URLが長すぎます。")
  .optional()
  .nullable();

export const editProfileSchema = z
  .object({
    biography: biographySchema.optional(),
    externalUrl: externalUrlSchema
  })
  .refine((data) => data.biography !== undefined || data.externalUrl !== undefined, {
    message: "変更する項目がありません。"
  });

export const unknownRecordSchema = z.record(z.string(), z.unknown());
