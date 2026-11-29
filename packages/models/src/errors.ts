/**
 * The endpoint answered cleanly, but the message carried neither text nor a
 * call. Reasoning-channel endpoints do this normally when their thinking ate
 * the output budget, so one fresh request in the same turn is the honest fix —
 * blaming the endpoint on the first shrug is not.
 */
export class EmptyReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmptyReplyError";
  }
}
