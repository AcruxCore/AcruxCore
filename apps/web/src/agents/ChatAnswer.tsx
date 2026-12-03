import { useLayoutEffect, useRef } from 'react';
import { renderAnswer } from '@/widget/render-answer';

/**
 * An agent's answer in the dashboard chat, rendered like the website widget renders it:
 * paragraphs, lists, bold, inline code and http(s) links that open in a new tab. The answer
 * may repeat text from untrusted documents, so it is never parsed as HTML; see
 * {@link renderAnswer}.
 */
export function ChatAnswer({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren(renderAnswer(text, document));
  }, [text]);
  return (
    <div
      ref={ref}
      data-testid="chat-answer"
      className="flex flex-col gap-2 text-[13.5px] leading-relaxed text-ink [&_a]:text-accent [&_a]:underline [&_code]:font-mono [&_code]:text-[12.5px] [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5"
    />
  );
}
