import { useState } from 'react';
import type { AgentStep } from '@/api';
import { cn } from '@/lib/cn';
import { summarizeArguments } from './agent-format';

export interface RunStepsProps {
  steps: AgentStep[];
  /**
   * Tool names that read a knowledge base, mapped to the base's name: `search_…` for a
   * documents base (shown as "Searched") and `query_…` for a tables base ("Queried").
   */
  searchTools: Map<string, string>;
  /** Start expanded (a live run) or collapsed (a finished one). */
  defaultOpen?: boolean;
  running?: boolean;
}

/**
 * The steps an agent took on one message: each model call, each search and each tool
 * call with whether it worked and the start of what it returned.
 */
export function RunSteps({ steps, searchTools, defaultOpen = false, running = false }: RunStepsProps) {
  const [open, setOpen] = useState(defaultOpen);
  const calls = steps.filter((s) => s.kind === 'tool').length;
  const failed = steps.filter((s) => s.kind === 'tool' && !s.ok).length;
  if (steps.length === 0 && !running) return null;

  return (
    <div className="rounded-lg border border-line-soft bg-elevated/60 text-[12.5px]" data-testid="run-steps">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-muted hover:text-ink"
        aria-expanded={open}
      >
        <span className={cn('inline-block transition-transform', open && 'rotate-90')}>›</span>
        <span>
          {running ? 'Working' : 'Steps'} · {calls} {calls === 1 ? 'tool call' : 'tool calls'}
          {failed > 0 && <span className="text-danger"> · {failed} failed</span>}
        </span>
      </button>
      {open && (
        <ol className="flex flex-col gap-1.5 border-t border-line-soft px-3 py-2">
          {steps.map((s, i) => (
            <li key={i}>
              <StepLine step={s} searchTools={searchTools} />
            </li>
          ))}
          {running && <li className="text-faint">…</li>}
        </ol>
      )}
    </div>
  );
}

function StepLine({ step, searchTools }: { step: AgentStep; searchTools: Map<string, string> }) {
  if (step.kind === 'llm') {
    if (step.toolCalls.length === 0) return <p className="text-muted">Model wrote the answer.</p>;
    return (
      <div className="text-muted">
        Model called{' '}
        {step.toolCalls.map((c, i) => (
          <span key={i}>
            {i > 0 && ', '}
            <span className="font-mono text-ink">{c.name}</span>
            <span className="text-faint">({summarizeArguments(c.arguments)})</span>
          </span>
        ))}
      </div>
    );
  }
  const kb = searchTools.get(step.name);
  return (
    <div>
      <p className="flex items-center gap-2">
        <span className={step.ok ? 'text-accent' : 'text-danger'}>{step.ok ? '✓' : '✕'}</span>
        <span className="text-muted">{kb ? `${step.name.startsWith('query_') ? 'Queried' : 'Searched'} ${kb}` : 'Tool'}</span>
        <span className="font-mono text-ink">{step.name}</span>
      </p>
      {step.preview && (
        <p className="ml-5 mt-0.5 line-clamp-3 whitespace-pre-wrap break-words font-mono text-[11.5px] text-faint">{step.preview}</p>
      )}
    </div>
  );
}
