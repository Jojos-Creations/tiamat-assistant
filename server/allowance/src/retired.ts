/** A Durable Object class whose feature is gone but whose stored data is still deployed; every call is refused. */

export class RetiredStore {
  fetch(): Response {
    return Response.json({ error: 'gone' }, { status: 410 });
  }
}
