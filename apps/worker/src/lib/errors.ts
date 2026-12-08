import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ApiErrorBody } from '@detour/shared/src/api';

export class ApiError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, code = 'bad_request'): ApiError =>
  new ApiError(400, code, message);

export const errorBody = (code: string, message: string): ApiErrorBody => ({
  error: { code, message },
});
