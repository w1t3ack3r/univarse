// Spec 0020 A2: a command's stdout carries its answers and nothing else, because whoever runs it reads the last line.
import { ConsoleLogger, type LogLevel } from '@nestjs/common';

/** Nest's console logger, writing every level to stderr. By itself it writes only `error` there, and a warning to stdout. */
export class StderrLogger extends ConsoleLogger {
  protected override printMessages(messages: unknown[], context?: string, logLevel?: LogLevel, _stream?: 'stdout' | 'stderr', errorStack?: unknown): void {
    super.printMessages(messages, context, logLevel, 'stderr', errorStack);
  }
}
