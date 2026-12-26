'use client';

import { X } from 'lucide-react';
import {
  Dialog as DialogPrimitive,
  DropdownMenu as MenuPrimitive,
  Tabs as TabsPrimitive,
  Tooltip as TooltipPrimitive,
} from 'radix-ui';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Button, type ButtonProps } from './basic';

export const TooltipProvider = ({ children }: { children: ReactNode }) => (
  <TooltipPrimitive.Provider delayDuration={200}>{children}</TooltipPrimitive.Provider>
);
export const Tooltip = ({ text, children }: { text: ReactNode; children: ReactNode }) => (
  <TooltipPrimitive.Root>
    <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        sideOffset={6}
        className="z-50 max-w-xs rounded-lg bg-foreground px-2.5 py-1.5 text-xs text-background shadow-lg"
      >
        {text}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  </TooltipPrimitive.Root>
);

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** A panel at the side for details, a window in the middle for forms. */
  variant?: 'window' | 'panel';
  wide?: boolean;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  variant = 'window',
  wide,
}: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          {...(!description && { 'aria-describedby': undefined })}
          className={cn(
            'fixed z-50 flex flex-col bg-card shadow-2xl outline-none data-[state=closed]:animate-out data-[state=open]:animate-in',
            variant === 'panel'
              ? 'inset-y-0 right-0 w-full max-w-xl border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right'
              : 'top-1/2 left-1/2 max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-xl border data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
            wide && 'max-w-3xl',
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b px-5 py-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="font-semibold [overflow-wrap:anywhere]">
                {title}
              </DialogPrimitive.Title>
              {description && (
                <DialogPrimitive.Description className="mt-0.5 text-[13px] text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Kapat">
                <X />
              </Button>
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Asks before something that cannot be undone. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  text,
  action,
  onConfirm,
  isPending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  text: ReactNode;
  action: string;
  onConfirm: () => void;
  isPending?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title}>
      <div className="text-muted-foreground [overflow-wrap:anywhere]">{text}</div>
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={() => onOpenChange(false)}>Vazgeç</Button>
        <Button variant="danger" isLoading={isPending ?? false} onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </Dialog>
  );
}

export function ConfirmButton({
  confirm,
  mutation,
  ...props
}: Omit<ButtonProps, 'onClick'> & {
  confirm: { title: string; text: ReactNode; action: string };
  mutation: {
    mutate: (input: void, options: { onSettled: () => void }) => void;
    isPending: boolean;
  };
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="danger" {...props} onClick={() => setOpen(true)} />
      <ConfirmDialog
        {...confirm}
        open={open}
        onOpenChange={setOpen}
        isPending={mutation.isPending}
        onConfirm={() => mutation.mutate(undefined, { onSettled: () => setOpen(false) })}
      />
    </>
  );
}

export function Menu({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
  return (
    <MenuPrimitive.Root>
      <MenuPrimitive.Trigger asChild>{trigger}</MenuPrimitive.Trigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Content
          align="end"
          sideOffset={6}
          className="z-50 max-h-80 min-w-44 overflow-y-auto rounded-xl border bg-card p-1 shadow-lg data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          {children}
        </MenuPrimitive.Content>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}
export const MenuItem = ({
  danger,
  className,
  ...props
}: ComponentProps<typeof MenuPrimitive.Item> & { danger?: boolean }) => (
  <MenuPrimitive.Item
    className={cn(
      'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted [&_svg]:size-4 [&_svg]:text-muted-foreground',
      danger && 'text-critical [&_svg]:text-critical',
      className,
    )}
    {...props}
  />
);
export const MenuLabel = ({ children }: { children: ReactNode }) => (
  <MenuPrimitive.Label className="px-2.5 py-1.5 text-xs text-muted-foreground">
    {children}
  </MenuPrimitive.Label>
);
export const MenuSeparator = () => <MenuPrimitive.Separator className="my-1 h-px bg-border" />;

export function Tabs({
  tabs,
  ...props
}: { tabs: { value: string; label: string; content: ReactNode }[] } & Omit<
  ComponentProps<typeof TabsPrimitive.Root>,
  'children'
>) {
  return (
    <TabsPrimitive.Root defaultValue={tabs[0]!.value} {...props}>
      <TabsPrimitive.List className="mb-5 flex gap-1 overflow-x-auto border-b">
        {tabs.map(({ value, label }) => (
          <TabsPrimitive.Trigger
            key={value}
            value={value}
            className="-mb-px border-b-2 border-transparent px-3 py-2 whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:border-primary data-[state=active]:font-medium data-[state=active]:text-foreground"
          >
            {label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {tabs.map(({ value, content }) => (
        <TabsPrimitive.Content key={value} value={value} className="outline-none">
          {content}
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
}
