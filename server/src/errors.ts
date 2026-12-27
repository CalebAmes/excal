export type ErrorCode =
  | "bad_request"
  | "invalid_json"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "payload_too_large"
  | "internal_error";

export class ApiError extends Error {
  status: 400 | 401 | 403 | 404 | 413 | 500;
  code: ErrorCode;
  constructor(status: ApiError["status"], code: ErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (message: string) =>
  new ApiError(400, "bad_request", message);

export const notFound = (message: string) =>
  new ApiError(404, "not_found", message);

export const forbidden = (message: string) =>
  new ApiError(403, "forbidden", message);

export const errorBody = (code: ErrorCode, message: string) => ({
  error: { code, message },
});
