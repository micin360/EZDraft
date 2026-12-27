/**
 * Writes to the page only when something differs (#708, D-252). The app works its state out again after every
 * pause in typing. A `<style>` written again unchanged makes the browser work out the styles of the whole page
 * anew (over 100 ms in a script of 3,000 paragraphs), a text or a variable those of the elements it reaches.
 */

/** The text of an element (a `<style>` too). True = it was written. */
export function showText(el: Element, text: string): boolean {
  if (el.textContent === text) return false;
  el.textContent = text;
  return true;
}

/** A property or a variable of an element's own style; null = none. True = it was written. */
export function writeStyle(el: HTMLElement, name: string, value: string | null): boolean {
  const now = el.style.getPropertyValue(name);
  if (now === (value ?? '')) return false;
  if (value === null) el.style.removeProperty(name);
  else el.style.setProperty(name, value);
  return true;
}
