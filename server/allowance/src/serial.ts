/**
 * Runs critical sections one at a time. A Durable Object interleaves requests at every await, so a read-check-write
 * on its storage needs this to stay exact under concurrent turns.
 */
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}
