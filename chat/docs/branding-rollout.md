# Kiddo Chat branding rollout

The app is named **Kiddo Chat**, with **kiddo.** as its wordmark. Qwen remains the underlying model name: the model header, answer model labels, settings, diagnostics, backend aliases, and “Powered by Qwen” attribution retain it. Existing conversation text is not rewritten.

The source rename covers chat, sign-in, privacy, browser metadata, accessibility labels, and history download filenames. The existing abstract asterisk symbol and favicon contain no Qwen text and are retained.

## Compatibility

Keep the `qwen-chat.*` browser storage keys, legacy logout cookie cleanup, and the `4bit` model ID and `qwen-4bit` gateway alias intact. Renaming them would add a data migration or risk breaking routing without improving the user interface. The repository, local directory, package name, and Vercel project identifier can retain their technical names.

## Hosted cutover

The production address is `kiddo-chat-zh.vercel.app` on the existing Vercel project, and `qwen38-chat-zh.vercel.app` redirects to it ([hosting](../../docs/hosting.md)). The source rename does not change Google or Supabase dashboard settings, which live outside the repository, so check them against this list.

1. Add the exact production origin's `/auth/callback` URL to Supabase Authentication's redirect allowlist and set its Site URL to that origin. Retain exact callbacks for supported old and preview origins during the transition.
2. Update Google Auth Platform's public app name to **Kiddo Chat**, and its home/privacy links to the production origin and `/privacy`. Update authorized domains/origins where the Google configuration requires them. The OAuth client's redirect URI remains the existing Supabase `/auth/v1/callback` address unless the authentication architecture changes. Complete any required Google review.
3. Verify a full Google sign-in, privacy link, account access, cloud history, chat with the 4-bit model, sign-out, and download on the production origin, on desktop and mobile.
4. Browser storage is scoped by origin: local legacy history, cached history, pending changes, preferences, and sessions do not move automatically from the old address. Cloud-saved conversations remain associated with the same Supabase account. This rename adds no history import or cross-origin migration, so offer export of old-origin browser-only conversations and resolve pending saves before relying on the redirect.
5. Retire the old callbacks only when they are no longer needed.

Deployment, domain cutover, and provider-dashboard branding must be verified separately from a passing source build. Do not replace a documented working production URL with an unprovisioned address.
