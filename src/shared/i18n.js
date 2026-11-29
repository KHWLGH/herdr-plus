import { shared, setShared } from "herdr";

export const LANG_KEY = "plus.lang";

export function getLang() {
  try {
    return shared(LANG_KEY) === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

export function isEn() {
  return getLang() === "en";
}

export function setLang(lang) {
  const next = lang === "en" ? "en" : "zh";
  setShared(LANG_KEY, next);
  return next;
}

export function toggleLang() {
  return setLang(isEn() ? "zh" : "en");
}

export function tr(zh, en) {
  return getLang() === "en" ? en : zh;
}

export function langLabel(code = getLang()) {
  return code === "en" ? "English" : "简体中文";
}
