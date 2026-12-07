import * as React from 'react';

/**
 * Where to centre the banner so it clears the Assistant panel of `pageId`: the middle of the wider free side, when the
 * banner fits there; undefined to centre it in the window. Looked at again as the window and the row's panels move.
 */
export function useBesidePanel(banner: React.RefObject<HTMLElement | null>, pageId: string | undefined): number | undefined {
  const [left, setLeft] = React.useState<number | undefined>(undefined);
  React.useEffect(() => {
    if (pageId === undefined) return setLeft(undefined);
    const look = (): void => {
      const panel = document.querySelector(`[data-assistant-panel][data-assistant-page="${CSS.escape(pageId)}"]`)?.getBoundingClientRect();
      const width = (banner.current?.offsetWidth ?? 0) + 32;
      if (!panel || panel.width === 0) return setLeft(undefined);
      const [before, after] = [panel.left, window.innerWidth - panel.right];
      setLeft(before >= after ? (before >= width ? before / 2 : undefined) : after >= width ? panel.right + after / 2 : undefined);
    };
    look();
    const timer = setInterval(look, 200);
    return () => clearInterval(timer);
  }, [banner, pageId]);
  return left;
}
