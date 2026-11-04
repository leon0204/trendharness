/** Actionable editorial or recovery failure without credentials or raw provider responses. */
export class NewsVideoError extends Error {
  constructor(readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'NewsVideoError'
  }
}
