/** What each band draws: its parts where it has them, since the band's own box can reach up over the panels' footers. */
export function bandBoxes(): DOMRect[] {
  return [...document.querySelectorAll('[data-column-band]')].flatMap((band) => {
    const parts = [...band.children].filter((part) => part.hasAttribute('data-column-slot'));
    return (parts.length > 0 ? parts : [band]).map((part) => part.getBoundingClientRect());
  });
}
