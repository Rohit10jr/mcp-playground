export class PostNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`Post ${id} not found`);
    this.name = "PostNotFoundError";
  }
}

export class PostValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PostValidationError";
  }
}
