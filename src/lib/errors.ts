export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function validationError(message: string, details?: unknown): ApiError {
  return new ApiError(400, "VALIDATION_ERROR", message, details);
}

export function unauthorizedError(message = "Invalid or missing API key"): ApiError {
  return new ApiError(401, "UNAUTHORIZED", message);
}

export function notFoundError(message: string): ApiError {
  return new ApiError(404, "NOT_FOUND", message);
}

export function conflictError(code: string, message: string, details?: unknown): ApiError {
  return new ApiError(409, code, message, details);
}

export function unprocessableError(code: string, message: string, details?: unknown): ApiError {
  return new ApiError(422, code, message, details);
}

export function formatErrorResponse(err: unknown): {
  status: number;
  body: { error: { code: string; message: string; details?: unknown } };
} {
  if (err instanceof ApiError) {
    return {
      status: err.statusCode,
      body: {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      },
    };
  }

  console.error("Unhandled API error:", err);
  return {
    status: 500,
    body: {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected internal error occurred.",
      },
    },
  };
}
