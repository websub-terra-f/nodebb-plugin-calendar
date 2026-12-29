import type { LocaleInput } from '@fullcalendar/core';
import allLocales from '@fullcalendar/core/locales-all';
import { getLanguage } from 'translator';

import { getConfig } from './globals';

export const getLang = (): string => {
  let lang = '';
  try {
    lang = getConfig().userLang || getLanguage() || '';
  } catch (e) {
    lang = '';
  }
  return lang.replace(/_/g, '-') || 'en';
};

// Same lookup FullCalendar does: "pt-BR" → "pt-br" → "pt"
export const findLocale = (lang: string): LocaleInput | undefined => {
  const parts = lang.toLowerCase().split('-');
  for (let i = parts.length; i > 0; i -= 1) {
    const code = parts.slice(0, i).join('-');
    const found = allLocales.find(l => l.code === code);
    if (found) {
      return found;
    }
  }
  return undefined;
};
