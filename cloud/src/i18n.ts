// The Worker's text language: HUB_LANG (kept equal to [owner] language by `noop cloud deploy` and the host's tick,
// src/cloud.ts syncWorkerLanguage); "en" gives English, anything else Simplified Chinese. The env never changes within
// an isolate, so each entry point applies it, unless the host switched this isolate itself (hostLanguage).
let en = false, switched = false;
export const setLang = (lang?: string) => { en = /^en/i.test(lang ?? ""); };
/** For the entry points: the isolate's env value, which is the secret as it was when the isolate started. */
export const followEnv = (lang?: string) => { if (!switched) setLang(lang); };
export const L = (english: string, zh: string): string => (en ? english : zh);

/** `POST /api/host/language` { language }, from the host that just re-put HUB_LANG: this isolate switches at once. Its
 *  env is still the old secret and the object restarts only once idle (one kept busy stayed English for 80 s on
 *  2026-12-09), so from here on it follows the host's word; isolates that start later read the new secret. */
export const hostLanguage = (body: { language?: unknown } | null): Response => {
  if (typeof body?.language !== "string" || !body.language) return Response.json({ error: "language required" }, { status: 400 });
  switched = true;
  setLang(body.language);
  return Response.json({ ok: true });
};
/** Tests: back to following the env. */
export const resetLang = () => { en = false; switched = false; };
