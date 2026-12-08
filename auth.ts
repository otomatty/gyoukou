import { defineAuth } from "void/auth";

/**
 * ダッシュボードは本人だけが使う。登録できるのは OWNER_EMAIL のメールアドレスだけで、
 * 登録のときに SETUP_CODE(合言葉)も求める。どちらかが未設定なら、誰も登録できない。
 */
export default defineAuth(({ defaults, env }) => ({
  ...defaults,
  databaseHooks: {
    user: {
      create: {
        before: async (user, context) => {
          const owner = (env as Record<string, string | undefined>).OWNER_EMAIL;
          const code = (env as Record<string, string | undefined>).SETUP_CODE;
          const headers = context?.headers ?? context?.request?.headers;
          const given = headers?.get("x-setup-code");
          const allowed =
            Boolean(owner && code) &&
            user.email.toLowerCase() === owner!.toLowerCase() &&
            given === code;
          if (!allowed) {
            return false;
          }
        },
      },
    },
  },
}));
