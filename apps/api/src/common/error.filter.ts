import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { Prisma } from '@postrota/database';
import { AppError, ERROR_STATUS, type ErrorCode, type ErrorResponse } from '@postrota/shared';
import { failSpan, type Span } from '@postrota/shared/tracing';
import type { Request, Response } from 'express';

const CODE_BY_STATUS = new Map<number, ErrorCode>([
  [400, 'validation_failed'],
  [401, 'unauthenticated'],
  [403, 'forbidden'],
  [404, 'not_found'],
  [409, 'conflict'],
  [413, 'payload_too_large'],
  [429, 'rate_limited'],
  [503, 'service_unavailable'],
]);

function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') return new AppError('conflict', 'This record already exists');
    if (error.code === 'P2025') return new AppError('not_found', 'Record not found');
    return null;
  }
  const status =
    error instanceof HttpException
      ? error.getStatus()
      : (error as { status?: unknown } | null)?.status; // body-parser errors
  if (typeof status !== 'number') return null;
  const code = CODE_BY_STATUS.get(status) ?? (status < 500 ? 'validation_failed' : null);
  return code && new AppError(code, (error as Error).message);
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorFilter.name);

  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const requestId = http.getRequest<Request>().id as string;

    let known = toAppError(error);
    if (!known) {
      this.logger.error({ err: error, requestId }, 'Unhandled error');
      const { span } = response.locals as { span?: Span };
      if (span) failSpan(span, error);
      known = new AppError('internal_error', 'Something went wrong');
    }
    if (known.retryAfterSeconds) response.setHeader('Retry-After', known.retryAfterSeconds);
    const body: ErrorResponse = {
      error: {
        code: known.code,
        message: known.message,
        ...(known.details !== undefined && { details: known.details }),
        requestId,
      },
    };
    response.status(ERROR_STATUS[known.code]).json(body);
  }
}
