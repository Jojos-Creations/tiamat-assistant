/** The registrable domains the Assistant is kept to host by host, as the person set them. Each call answers the whole list. */
export interface GuardedBridge {
  list(): Promise<string[]>;
  add(site: string): Promise<string[]>;
  remove(site: string): Promise<string[]>;
}

/** A bridge that may carry the list: only where the Assistant add-on is loaded. */
export type WithGuarded = { guardedSites?: GuardedBridge };
