/** An error the API returns to the caller as `{ status: code }` with the given HTTP status. */
export class AppError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
  ) {
    super(code);
  }
}
