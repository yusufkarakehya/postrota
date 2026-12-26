'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useId, type ComponentProps, type ReactNode } from 'react';
import {
  Controller,
  FormProvider,
  get,
  useForm as useHookForm,
  useFormContext,
  type DefaultValues,
  type FieldValues,
  type Path,
  type UseFormReturn,
} from 'react-hook-form';
import { z } from 'zod';
import { ApiError, errorText } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button, Input, Notice, Select, Switch, Textarea } from './basic';

z.config(z.locales.tr());

export function useForm<Input extends FieldValues, Output>(
  schema: z.ZodType<Output, Input>,
  defaultValues: DefaultValues<Input>,
) {
  return useHookForm<Input, unknown, Output>({ resolver: zodResolver(schema), defaultValues });
}

/** An empty number field means "no limit". */
export const optionalNumber = (schema: z.ZodType<number, number> = z.int().min(0)) =>
  z
    .string()
    .trim()
    .transform((value) => (value === '' ? null : Number(value.replace(',', '.'))))
    .pipe(schema.nullable());
export const toText = (value: number | null | undefined) => (value == null ? '' : String(value));
export const password = z.string().min(12, 'En az 12 karakter olmalı').max(200);

interface FormProps<Input extends FieldValues, Output> {
  form: UseFormReturn<Input, unknown, Output>;
  onSubmit: (values: Output) => Promise<unknown>;
  submit: string;
  onCancel?: () => void;
  children: ReactNode;
  className?: string;
}

export function Form<Input extends FieldValues, Output>({
  form,
  onSubmit,
  submit,
  onCancel,
  children,
  className,
}: FormProps<Input, Output>) {
  const { errors, isSubmitting } = form.formState;
  const send = form.handleSubmit(async (values) => {
    try {
      await onSubmit(values);
    } catch (error) {
      const known = error instanceof ApiError ? error.fields : [];
      const fields = known.filter(({ field }) => get(form.getValues(), field) !== undefined);
      for (const { field, errors: messages } of fields) {
        form.setError(field as Path<Input>, { message: messages.join(', ') });
      }
      if (fields.length === 0) form.setError('root', { message: errorText(error) });
    }
  });
  return (
    <FormProvider {...form}>
      <form
        noValidate
        onSubmit={(event) => void send(event)}
        className={cn('space-y-4', className)}
      >
        {children}
        {errors.root?.message && <Notice tone="critical">{errors.root.message}</Notice>}
        <div className="flex justify-end gap-2 pt-1">
          {onCancel && <Button onClick={onCancel}>Vazgeç</Button>}
          <Button type="submit" variant="primary" isLoading={isSubmitting}>
            {submit}
          </Button>
        </div>
      </form>
    </FormProvider>
  );
}

interface FieldProps {
  name: string;
  label: string;
  help?: ReactNode;
}

function useField({ name, help }: Omit<FieldProps, 'label'>) {
  const id = useId();
  const { getFieldState, formState, register } = useFormContext();
  const error = getFieldState(name, formState).error?.message;
  const describedBy = error || help ? `${id}-help` : undefined;
  return {
    id,
    error,
    register,
    aria: { 'aria-invalid': !!error, 'aria-describedby': describedBy },
  };
}

function FieldFrame({
  id,
  label,
  help,
  error,
  children,
}: Omit<FieldProps, 'name'> & { id: string; error: string | undefined; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">
        {label}
      </label>
      {children}
      {(error || help) && (
        <p
          id={`${id}-help`}
          className={cn('mt-1.5 text-xs text-muted-foreground', error && 'text-critical')}
        >
          {error ?? help}
        </p>
      )}
    </div>
  );
}

export function TextField({
  name,
  label,
  help,
  ...props
}: FieldProps & Omit<ComponentProps<'input'>, 'name'>) {
  const { id, error, register, aria } = useField({ name, help });
  return (
    <FieldFrame {...{ id, label, help, error }}>
      <Input id={id} {...aria} {...props} {...register(name)} />
    </FieldFrame>
  );
}

export function TextareaField({
  name,
  label,
  help,
  ...props
}: FieldProps & Omit<ComponentProps<'textarea'>, 'name'>) {
  const { id, error, register, aria } = useField({ name, help });
  return (
    <FieldFrame {...{ id, label, help, error }}>
      <Textarea id={id} {...aria} {...props} {...register(name)} />
    </FieldFrame>
  );
}

export function SelectField({
  name,
  label,
  help,
  options,
  ...props
}: FieldProps & {
  options: { value: string; label: string }[];
} & Omit<ComponentProps<'select'>, 'name'>) {
  const { id, error, register, aria } = useField({ name, help });
  return (
    <FieldFrame {...{ id, label, help, error }}>
      <Select id={id} {...aria} {...props} {...register(name)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </FieldFrame>
  );
}

export function SwitchField({ name, label, help }: FieldProps) {
  const id = useId();
  return (
    <Controller
      name={name}
      render={({ field }) => (
        <div className="flex items-start justify-between gap-4 rounded-lg border px-3.5 py-3">
          <div>
            <label htmlFor={id} className="text-[13px] font-medium">
              {label}
            </label>
            {help && <p className="mt-0.5 text-xs text-muted-foreground">{help}</p>}
          </div>
          <Switch id={id} checked={field.value as boolean} onCheckedChange={field.onChange} />
        </div>
      )}
    />
  );
}

/** Several choices from a short list, stored as an array of values. */
export function ChecksField({
  name,
  label,
  help,
  options,
}: FieldProps & { options: { value: string; label: string; help?: string }[] }) {
  const { id, error, register } = useField({ name, help });
  return (
    <fieldset aria-describedby={error || help ? `${id}-help` : undefined}>
      <legend className="mb-1.5 text-[13px] font-medium">{label}</legend>
      <div className="max-h-64 divide-y overflow-y-auto rounded-lg border">
        {options.map((option) => (
          <label
            key={option.value}
            className="flex cursor-pointer items-start gap-2.5 px-3.5 py-2.5 hover:bg-muted/50"
          >
            <input
              type="checkbox"
              value={option.value}
              className="mt-0.5 size-4 accent-primary"
              {...register(name)}
            />
            <span className="min-w-0 text-[13px]">
              {option.label}
              {option.help && (
                <span className="block text-xs text-muted-foreground">{option.help}</span>
              )}
            </span>
          </label>
        ))}
        {options.length === 0 && (
          <p className="px-3.5 py-3 text-[13px] text-muted-foreground">Seçilecek kayıt yok.</p>
        )}
      </div>
      {(error || help) && (
        <p
          id={`${id}-help`}
          className={cn('mt-1.5 text-xs text-muted-foreground', error && 'text-critical')}
        >
          {error ?? help}
        </p>
      )}
    </fieldset>
  );
}
