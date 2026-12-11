import { LOG_LEVELS, type LogLevel } from './config';

/**
 * Minimal dependency-free structured JSON logger.
 *
 * Every line is a JSON object with `timestamp`, `level`, `message`, and any
 * context fields. Level filtering is done before serialization.
 */

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export type LogContext = Record<string, unknown>;

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  child(context: LogContext): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  context?: LogContext;
  /** Defaults to writing one line to stdout. */
  sink?: (line: string) => void;
}

function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && (LOG_LEVELS as readonly string[]).includes(value);
}

function resolveLevel(level?: LogLevel): LogLevel {
  if (level !== undefined) {
    return level;
  }
  const fromEnv = process.env.LOG_LEVEL;
  return isLogLevel(fromEnv) ? fromEnv : 'info';
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = resolveLevel(options.level);
  const baseContext = options.context ?? {};
  const sink = options.sink ?? ((line: string) => process.stdout.write(`${line}\n`));
  const threshold = LEVEL_PRIORITY[level];

  const log = (entryLevel: LogLevel, message: string, context?: LogContext): void => {
    if (LEVEL_PRIORITY[entryLevel] < threshold) {
      return;
    }
    const record = {
      timestamp: new Date().toISOString(),
      level: entryLevel,
      message,
      ...baseContext,
      ...context,
    };
    let line: string;
    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({
        timestamp: new Date().toISOString(),
        level: entryLevel,
        message,
        logError: 'Failed to serialize log context',
      });
    }
    sink(line);
  };

  return {
    debug: (message, context) => log('debug', message, context),
    info: (message, context) => log('info', message, context),
    warn: (message, context) => log('warn', message, context),
    error: (message, context) => log('error', message, context),
    child: (context) =>
      createLogger({
        level,
        context: { ...baseContext, ...context },
        sink,
      }),
  };
}
