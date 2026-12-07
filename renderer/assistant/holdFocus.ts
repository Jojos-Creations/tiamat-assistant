/** Puts the keyboard in `field` and, for a while, gives it back when it drops to nothing or to something around the field (a slot just opened is unfocusable for a moment),
 * or is handed back to where it was with no key or press from the person (a closing menu's button). Anywhere else it went by the person's act, a press inside a web page included, and this ends. */
export function holdFocus(field: HTMLElement, forMs = 4000): () => void {
  const [until, origin] = [Date.now() + forMs, document.activeElement];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let acted = false;
  const heard = (e: Event) => (e.type === 'keydown' ? void (acted = true) : stop());
  const stop = () => {
    clearTimeout(timer);
    for (const type of ['pointerdown', 'keydown']) document.removeEventListener(type, heard, true);
  };
  const tick = () => {
    const active = document.activeElement;
    const dropped = active === null || active === document.body || active.contains(field) || (active === origin && !acted && active.tagName !== 'WEBVIEW');
    if ((active !== field && !dropped) || Date.now() >= until) return stop();
    if (active !== field) field.focus();
    timer = setTimeout(tick, 50);
  };
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, heard, true);
  field.focus(), tick();
  return stop;
}
