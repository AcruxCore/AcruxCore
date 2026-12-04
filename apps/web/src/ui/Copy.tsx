import { useState } from 'react';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/copy-text';

export interface CopyButtonProps {
  value: string;
  className?: string;
  /** Label shown before copying. Defaults to "Copy". */
  label?: string;
}

/**
 * Button that copies `value` to the clipboard and briefly confirms.
 *
 * Works on a plain-HTTP page too (see `copyText`). When the browser refuses
 * every way of copying, the button says so instead of doing nothing, so the
 * user knows to select the text by hand.
 *
 * @param value - Text to copy.
 * @param label - Idle label (default "Copy"); switches to "Copied" or
 *   "Copy failed" for 1.5s.
 */
export function CopyButton({ value, className, label = 'Copy' }: CopyButtonProps) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  return (
    <button
      type="button"
      onClick={async () => {
        setResult((await copyText(value)) ? 'copied' : 'failed');
        window.setTimeout(() => setResult(null), 1500);
      }}
      className={cn(
        'rounded-md border border-line px-2.5 py-1.5 text-[12px] font-medium text-muted',
        'transition-colors hover:border-faint hover:text-ink',
        className,
      )}
    >
      {result === 'copied' ? 'Copied' : result === 'failed' ? 'Copy failed' : label}
    </button>
  );
}
