import { Param, ValidationPipe, type PipeTransform, type ValidationError } from '@nestjs/common';
import { AppError, notFound } from '@postrota/shared';
import { Transform } from 'class-transformer';
import { isUUID, ValidateIf } from 'class-validator';

const flatten = (errors: ValidationError[], prefix = ''): { field: string; errors: string[] }[] =>
  errors.flatMap((error) => {
    const field = prefix + error.property;
    const own = error.constraints ? [{ field, errors: Object.values(error.constraints) }] : [];
    return [...own, ...flatten(error.children ?? [], `${field}.`)];
  });

export const validationPipe = () =>
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors) =>
      new AppError('validation_failed', 'Request validation failed', flatten(errors)),
  });

class UuidPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (!isUUID(value)) throw notFound('Resource');
    return value as string;
  }
}

export const UuidParam = (name: string) => Param(name, new UuidPipe());

/** Unlike IsOptional, an explicit null is still validated. */
export const Optional = () => ValidateIf((_object, value) => value !== undefined);

const mapString = (fn: (value: string) => string) =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? fn(value) : value));

export const Trim = () => mapString((value) => value.trim());
export const NormalizeEmail = () => mapString((value) => value.trim().toLowerCase());
