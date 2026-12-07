/** The one class this server takes from the Workers runtime module, typed here so it builds without workers-types. */
declare module 'cloudflare:workers' {
  export class WorkerEntrypoint<E = unknown> {
    protected readonly env: E;
  }
}
