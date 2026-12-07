import { icon } from './icons';

const KEY = 'duckdb-viewer:theme';
type Theme = 'system' | 'light' | 'dark';
const ORDER: Theme[] = ['system', 'light', 'dark'];
const LABEL: Record<Theme, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };
const ICON = { system: 'monitor', light: 'sun', dark: 'moon' } as const;

/** Cycles system → light → dark; stored in localStorage and applied as <html data-theme>. */
export function initTheme(button: HTMLButtonElement): void {
  let theme = (localStorage.getItem(KEY) as Theme | null) ?? 'system';
  const apply = () => {
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    button.innerHTML = icon(ICON[theme], 15);
    button.title = `${LABEL[theme]} (click to change)`;
  };
  button.onclick = () => {
    theme = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
    localStorage.setItem(KEY, theme);
    apply();
  };
  apply();
}
