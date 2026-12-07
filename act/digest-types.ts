/** One interactive element of the digest, split out of types.ts. */

/** One interactive element as the model sees it — never the page's raw markup. */
export interface DigestElement {
  /** Stable id for this turn's digest; a ref from a previous digest is stale once the page changes. */
  ref: string;
  role: string;
  name: string;
  value?: string;
  visible: boolean;
  enabled: boolean;
  /** A password, card or one-time-code field: `value` is withheld unless the run allows secrets. */
  secret?: boolean;
  /** A link's absolute destination, so the loop can check it against the blocklists before clicking. */
  href?: string;
  /** What the control shows besides its name, e.g. "checked", "selected", "collapsed". */
  state?: string;
  /** The text of the nearest heading above the element, so the model can tell which block it belongs to. */
  section?: string;
  /** For an element in a table row, the row's cells joined with " | ". */
  row?: string;
  /**
   * A picture or chart with no words of its own: the page gave no alt text, caption or data, or the name is only
   * a guess from the file name or the text around it. The model may ask to look at it (the `look` action).
   */
  unlabelled?: boolean;
  /** A link or button whose whole content is one picture: the model may look at that picture. */
  picture?: boolean;
  /**
   * For an element that is not on screen because a collapsed section holds it: the control that opens that section, as
   * `ref e4 ("Main")`. Written by the digest script from the page's own aria-controls / data-target links.
   */
  reveal?: string;
  /**
   * Written by the digest script: where the control stands when the list must lose some to make room for the controls of
   * another origin's frame (lower stays). Removed before the digest is returned.
   */
  keep?: number;
  /** The host of the frame it sits in, when that frame is another origin's (set by the browser, never read from the page). */
  frame?: string;
}
