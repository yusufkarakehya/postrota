'use client';

import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, Notice } from './basic';
import { Dialog } from './overlay';

export function CopyButton({ value, label = 'Kopyala' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => setCopied(true),
      () => toast.error('Kopyalanamadı. Metni seçip elle kopyala.'),
    );
  return (
    <Button variant="ghost" size="icon" aria-label={label} onClick={() => void copy()}>
      {copied ? <Check className="text-good" /> : <Copy />}
    </Button>
  );
}

export const CopyValue = ({ value, label }: { value: string; label?: string }) => (
  <div className="flex items-center gap-1 rounded-lg border bg-muted/50 py-1 pr-1 pl-3">
    <code className="min-w-0 flex-1 py-1 font-mono text-xs break-all select-all">{value}</code>
    <CopyButton value={value} {...(label && { label })} />
  </div>
);

/** For keys and secrets that the server never shows again. */
export function SecretDialog({
  secret,
  onClose,
  title,
  text,
}: {
  secret: string | null;
  onClose: () => void;
  title: string;
  text: string;
}) {
  return (
    <Dialog open={secret !== null} onOpenChange={onClose} title={title}>
      <div className="space-y-4">
        <Notice tone="warning">{text}</Notice>
        <CopyValue value={secret ?? ''} />
        <div className="flex justify-end">
          <Button variant="primary" onClick={onClose}>
            Kaydettim
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
