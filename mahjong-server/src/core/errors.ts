export type ErrorCode =
  | 'BAD_MESSAGE'
  | 'VERSION_MISMATCH'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'ROOM_IN_PROGRESS'
  | 'ROOM_NOT_READY'
  | 'NOT_ENOUGH_PLAYERS'
  | 'ALREADY_IN_ROOM'
  | 'NOT_IN_ROOM'
  | 'INVALID_CREDENTIALS'
  | 'NOT_YOUR_TURN'
  | 'INVALID_ACTION'
  | 'GAME_NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'STALE_VIEW'
  | 'PLAYER_MISMATCH'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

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
    code: 'INTERNAL_ERROR',
    message: err instanceof Error ? err.message : String(err),
  };
}
