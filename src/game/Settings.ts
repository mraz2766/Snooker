/** Player preferences, persisted in localStorage. */
import type { GuideLevel } from './GuideController';

export type Quality = 'auto' | 'high' | 'low';

export interface Settings {
  /** aim guide: full prediction, first leg only, or none */
  guideLevel: GuideLevel;
  slowmo: boolean;
  haptics: boolean;
  quality: Quality;
  /** wear marks on the cloth: chalk dust and faint ball tracks */
  clothMarks: boolean;
  /** 0..1 */
  sfxVolume: number;
  /** 0..1 */
  musicVolume: number;
}

const DEFAULTS: Settings = {
  guideLevel: 'full',
  slowmo: true,
  haptics: true,
  quality: 'auto',
  clothMarks: true,
  sfxVolume: 0.9,
  musicVolume: 0.7,
};
const KEY = 'csa.settings.v2';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const o = JSON.parse(raw) as Partial<Settings> & { guide?: boolean };
      // older saves had an on/off guide switch
      if (o.guideLevel === undefined && o.guide === false) o.guideLevel = 'off';
      delete o.guide;
      return { ...DEFAULTS, ...o };
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULTS };
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

/** Phones and small tablets: coarse pointer or a small screen. */
export function isMobile(): boolean {
  try {
    return matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 600;
  } catch {
    return false;
  }
}
