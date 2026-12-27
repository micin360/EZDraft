/**
 * The marks beside the script (#724): the notes' flags, the revisions' asterisks, the citations, the alternates and the
 * colleagues' cursors. Their layers are in `#paper-box`, which is as wide as the page and centred with it (paper.css):
 * whatever moves the paper sideways – a panel, the window, the split view – moves them with it, nothing is worked out.
 *
 * Drawn again (once a frame at most) only when the inside of the paper changed without an edit: the script is on screen
 * again, „Jen piš dál“ hid or showed its beginning, the fonts came, another zoom (`soon`).
 */
export interface PaperMarks {
  /** Draws them in the next frame. */
  soon(): void;
  /** The app's refresh drew them itself. */
  drawn(): void;
}

/** `editing` = an edit waits for the app's refresh, which draws them anyway: typing a new line asks for nothing here. */
export function paperMarks(box: HTMLElement, script: HTMLElement, draw: () => void, editing: () => boolean): PaperMarks {
  let frame = 0;
  /** The height of the paper they were last drawn for; 0 = not on screen. */
  let height = -1;
  const soon = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
      height = box.offsetHeight;
    });
  };
  if (typeof ResizeObserver !== 'undefined')
    new ResizeObserver(() => {
      if (box.offsetHeight === height) return;
      if (box.offsetHeight && !editing()) soon();
      else height = box.offsetHeight;
    }).observe(box);
  // („Jen piš dál“ is a class of the script; a short script is one page tall with it and without it.)
  new MutationObserver(soon).observe(script, { attributes: true, attributeFilter: ['class'] });
  document.fonts?.addEventListener?.('loadingdone', soon);
  return { soon, drawn: () => void (height = box.offsetHeight) };
}
