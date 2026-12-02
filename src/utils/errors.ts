/** An error with the HTTP status and stable error code the response carries. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

export function badRequest(message: string): RequestError {
  return new RequestError(400, 'bad_request', message);
}

export class NotFoundError extends RequestError {
  constructor(message: string) {
    super(404, 'account_not_found', message);
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends RequestError {
  constructor(code: string, message: string) {
    super(409, code, message);
    this.name = 'ConflictError';
  }
}

/** A valid request that breaks a financial rule: 422 with a stable code. */
export class RuleError extends RequestError {
  constructor(code: string, message: string) {
    super(422, code, message);
    this.name = 'RuleError';
  }
}

/** One or more fields of an otherwise well-formed request are invalid. */
export class ValidationError extends Error {
  readonly fields: Record<string, string>;

  constructor(fields: Record<string, string> = {}) {
    super('invalid input: ' + Object.keys(fields).sort().join(', '));
    this.name = 'ValidationError';
    this.fields = fields;
  }

  add(field: string, problem: string): this {
    this.fields[field] = problem;
    this.message = 'invalid input: ' + Object.keys(this.fields).sort().join(', ');
    return this;
  }

  get empty(): boolean {
    return Object.keys(this.fields).length === 0;
  }
}
