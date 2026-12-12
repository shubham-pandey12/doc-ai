const levels = { debug: 0, info: 1, warn: 2, error: 3 };
type LogLevel = keyof typeof levels;
const output = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };

let minimumLevel: LogLevel = 'info';

export function configureLogger(level: LogLevel): void {
  minimumLevel = level;
}

function write(level: LogLevel, tag: string, message: string, details: unknown[]): void {
  if (levels[level] < levels[minimumLevel]) return;
  output[level](`${new Date().toISOString()} [${tag}] ${message}`, ...details);
}

export const logger = {
  debug: (tag: string, message: string, ...details: unknown[]) => write('debug', tag, message, details),
  info: (tag: string, message: string, ...details: unknown[]) => write('info', tag, message, details),
  warn: (tag: string, message: string, ...details: unknown[]) => write('warn', tag, message, details),
  error: (tag: string, message: string, ...details: unknown[]) => write('error', tag, message, details),
};
