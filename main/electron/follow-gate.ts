/** What a run decides about the two directions of following, and what the app tells it. */
export interface FollowHooks<S> {
  /** Called just before the panel is made to load a page, so the reload gate counts it as no one's attempt. */
  beforePhoneLoad?: (phone: S) => void;
  /** True when the person's last move in `phone` came from the app's own controls (the address bar, back and forward). */
  isAppMove?: (phone: S) => boolean;
}

/**
 * What the run decides about the two directions of following. Without one, both directions follow freely.
 * `show` is filled in by followPhone, for the run to push a driver page to the panel once it has judged it.
 */
export interface FollowGate {
  /** The driver is on `url`: the panel may load it only after the run accepted that page. */
  mayShow(url: string): boolean;
  /** The panel moved to `url`; `byApp` is a move from the app's own controls. True when the driver may load it now. */
  panelMoved(url: string, byApp: boolean): boolean;
  show?: (url: string) => void;
}

