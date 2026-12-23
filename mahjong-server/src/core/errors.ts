import { ErrorCode } from './enums.js';

export { ErrorCode };

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  requestType?: string;
}

export class ServiceError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export function toErrorPayload(err: unknown): ErrorPayload {
  if (err instanceof ServiceError) return { code: err.code, message: err.message };
  return {
    code: ErrorCode.InternalError,
    message: err instanceof Error ? err.message : String(err),
  };
}
