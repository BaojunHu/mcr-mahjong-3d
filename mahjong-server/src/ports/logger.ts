export interface Logger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function createConsoleLogger(prefix = '[mahjong]'): Logger {
  return {
    info: (message, meta) => console.log(`${prefix} ${message}`, meta ?? ''),
    warn: (message, meta) => console.warn(`${prefix} ${message}`, meta ?? ''),
    error: (message, meta) => console.error(`${prefix} ${message}`, meta ?? ''),
  };
}

export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};
