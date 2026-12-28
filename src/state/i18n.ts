// The client's language: English by default, Simplified Chinese on request. Strings are written in place as
// L("English", "中文") so each text keeps both versions side by side; nothing is looked up by key.
import { effect, locale, signal, untracked } from "nsh";
import { setLocale } from "nsh/i18n";

export type Lang = "en" | "zh";
export const LANG_KEY = "hub.lang";
export const lang = signal<Lang>("en");
/** The text in the current language. Read inside a render or a function so a switch picks it up. */
export const L = (en: string, zh: string): string => (lang() === "zh" ? zh : en);

/** The language picker's rows, each named in its own language. */
export const LANGS: { id: Lang; label: string }[] = [
  { id: "en", label: "English" },
  { id: "zh", label: "简体中文" },
];

/** The locale to give the system for the picked language on a device in `device`: null keeps the device's own. */
export const interfaceLocale = (picked: Lang, device: string): "zh-CN" | null => (picked === "zh" && !/^zh\b/i.test(device) ? "zh-CN" : null);

/**
 * Tells the system the interface is Chinese when the device is not. Windows picks the font of each Chinese character by
 * the language: on an English system one word came in two fonts and two weights ("关闭").
 */
export function followLang() {
  const device = String(untracked(locale) ?? "");
  effect(() => setLocale(interfaceLocale(lang(), device)));
}
