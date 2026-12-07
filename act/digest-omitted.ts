/** The count of controls a digest leaves out, split out of types.ts. */

export interface DigestOmitted {
  /** How many controls the page has that are not in `elements` (cut by the window, the cap or a frame's share), so the model knows the list is not the whole page. */
  omittedElements?: number;
}
