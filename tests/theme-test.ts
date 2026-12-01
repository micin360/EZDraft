// Theme preference (issue #81): a device setting with its own key; 'system' = no data-theme attribute.
import './offline-setup';
import { getSetting, setSetting, storageChanged } from '../src/settings';
import { resolveTheme, themeAttr } from '../src/theme';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

eq('default: follow the system', getSetting('theme'), 'system');
eq('stored under aidraft.theme as the plain value', [setSetting('theme', 'dark'), localStorage.getItem('aidraft.theme')], [true, 'dark']);
for (const v of ['light', 'dark', 'system'] as const) {
  setSetting('theme', v);
  storageChanged('aidraft.theme');
  eq(`"${v}" is read back after a restart`, getSetting('theme'), v);
}
localStorage.setItem('aidraft.theme', 'purple');
storageChanged('aidraft.theme');
eq('an unknown stored value falls back to the system', getSetting('theme'), 'system');
localStorage.setItem('aidraft.theme', 'light');
storageChanged('aidraft.theme');
eq('a change from another window is read', getSetting('theme'), 'light');

eq('attribute: system = none, light / dark as is', [themeAttr('system'), themeAttr('light'), themeAttr('dark')], [null, 'light', 'dark']);
eq(
  'shown theme',
  [resolveTheme('system', true), resolveTheme('system', false), resolveTheme('light', true), resolveTheme('dark', false)],
  ['dark', 'light', 'light', 'dark'],
);
localStorage.removeItem('aidraft.theme');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
