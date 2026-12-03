import { useEffect, useState } from 'react';
import { useAgentEmbed, useSaveAgentEmbed } from '@/api';
import type { Agent, AgentEmbed } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { Button, CopyButton, Field, Input, MonoBlock, PageSpinner, Textarea, useToast } from '@/ui';
import { parseDomainLines, snippetFor } from './embed-format';

/**
 * The agent page's "Embed on website" tab: turn the widget on, list the sites it may run on,
 * set its look and its limits, and copy the snippet. Preview loads the real widget on this
 * page, which the API allows from the dashboard's own origin.
 */
export function AgentEmbedTab({ agent }: { agent: Agent }) {
  const embed = useAgentEmbed(agent.id);
  if (embed.isLoading || !embed.data) return <PageSpinner />;
  // Keyed on the saved values, so a save remounts the form with what the server stored.
  return <EmbedForm key={JSON.stringify(embed.data)} agent={agent} saved={embed.data} />;
}

function EmbedForm({ agent, saved }: { agent: Agent; saved: AgentEmbed }) {
  const toast = useToast();
  const { canWrite, canManageTeam } = useAuth();
  const save = useSaveAgentEmbed(agent.id);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [domains, setDomains] = useState(saved.allowedDomains.join('\n'));
  const [title, setTitle] = useState(saved.title);
  const [greeting, setGreeting] = useState(saved.greeting);
  const [color, setColor] = useState(saved.color);
  const [perHour, setPerHour] = useState(String(saved.messagesPerHour));
  const [cap, setCap] = useState(String(saved.dailyBudgetUsd));
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await save.mutateAsync({
        enabled,
        allowedDomains: parseDomainLines(domains),
        title: title.trim(),
        greeting: greeting.trim(),
        color,
        messagesPerHour: Number(perHour),
        dailyBudgetUsd: Number(cap),
      });
      toast.success('Widget settings saved');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
      <form onSubmit={submit} className="flex flex-col gap-5" data-testid="embed-form">
        <fieldset disabled={!canWrite} className="flex flex-col gap-5">
          <label className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} data-testid="embed-enabled" />
            Show this agent as a chat widget on my website
          </label>

          <Field
            label="Allowed domains"
            htmlFor="embed-domains"
            hint="One per line. example.com allows that site only, and *.example.com allows its subdomains. The widget does not load on any other site."
          >
            <Textarea
              id="embed-domains"
              rows={3}
              value={domains}
              onChange={(e) => setDomains(e.target.value)}
              placeholder={'example.com\n*.example.com'}
              className="font-mono text-[12.5px]"
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Title" htmlFor="embed-title" hint="Shown at the top of the chat. Empty uses the agent's name.">
              <Input id="embed-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder={agent.name} />
            </Field>
            <Field label="Colour" htmlFor="embed-color">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Pick a colour"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-9 w-12 flex-none cursor-pointer rounded border border-line bg-surface"
                />
                <Input id="embed-color" value={color} onChange={(e) => setColor(e.target.value)} className="font-mono" />
              </div>
            </Field>
          </div>

          <Field label="Greeting" htmlFor="embed-greeting" hint="The first message a visitor sees. Leave empty for none.">
            <Textarea id="embed-greeting" rows={2} maxLength={500} value={greeting} onChange={(e) => setGreeting(e.target.value)} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Messages per visitor per hour" htmlFor="embed-per-hour" hint="Counted per IP address.">
              <Input id="embed-per-hour" type="number" min={1} max={1000} value={perHour} onChange={(e) => setPerHour(e.target.value)} />
            </Field>
            <Field
              label="Daily spend cap (USD)"
              htmlFor="embed-cap"
              hint={
                canManageTeam
                  ? "When the widget's model calls reach this amount, it stops answering until 00:00 UTC."
                  : "When the widget's model calls reach this amount, it stops answering until 00:00 UTC. Only an owner or admin can change the cap."
              }
            >
              <Input
                id="embed-cap"
                type="number"
                min={0.01}
                step={0.01}
                value={cap}
                disabled={!canManageTeam}
                onChange={(e) => setCap(e.target.value)}
              />
            </Field>
          </div>
        </fieldset>

        {canWrite && !canManageTeam && !saved.keyActive && (
          <p className="text-[13px] text-muted" data-testid="embed-needs-admin">
            The widget has no active key, because it was never saved, its key was revoked or its cap was deleted. An owner or
            admin must save these settings first.
          </p>
        )}

        {error && <p className="text-[13px] text-danger" role="alert">{error}</p>}
        {canWrite && (
          <div>
            <Button type="submit" variant="primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        )}
      </form>

      <EmbedSidePanel saved={saved} />
    </div>
  );
}

function EmbedSidePanel({ saved }: { saved: AgentEmbed }) {
  const [preview, setPreview] = useState(false);
  if (!saved.publicId) {
    return (
      <aside className="flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold">Add to your site</h2>
        <p className="text-[12.5px] text-muted">Save the settings to get the code for your website.</p>
      </aside>
    );
  }
  const snippet = snippetFor(saved.publicId, window.location.origin);
  return (
    <aside className="flex flex-col gap-4" data-testid="embed-panel">
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-[15px] font-semibold">Add to your site</h2>
          <CopyButton value={snippet} label="Copy code" />
        </div>
        <p className="text-[12.5px] text-muted">
          Paste this before <span className="font-mono">&lt;/body&gt;</span> on each page that should show the chat.
        </p>
        <MonoBlock value={snippet} collapsible={false} />
      </div>

      {!saved.keyActive && (
        <p className="rounded-lg border border-warn/45 bg-warn/10 px-3 py-2 text-[12.5px] text-warn" data-testid="embed-key-revoked">
          The widget's key was revoked in Gateway → Virtual keys, or its daily budget was deleted in Gateway → Budgets, so
          the widget is not answering. Save the settings to put them back.
        </p>
      )}

      <div className="rounded-lg border border-line bg-surface px-3 py-2.5">
        <p className="text-[12px] text-faint">Spent today</p>
        <p className="text-[15px] font-semibold tabular-nums" data-testid="embed-spend">
          ${saved.spentTodayUsd.toFixed(2)} <span className="text-[12.5px] font-normal text-muted">of ${saved.dailyBudgetUsd.toFixed(2)}</span>
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Button variant="default" size="sm" disabled={!saved.enabled} onClick={() => setPreview((p) => !p)}>
          {preview ? 'Close preview' : 'Preview the widget here'}
        </Button>
        <p className="text-[12px] text-faint">
          {saved.enabled
            ? 'The chat button appears in the bottom-right corner of this page. Messages run the agent and count toward the cap.'
            : 'Turn the widget on and save to preview it.'}
        </p>
      </div>
      {preview && <WidgetPreview publicId={saved.publicId} />}
    </aside>
  );
}

/** Loads `/widget.js` on this page for one embed, and removes it again on unmount. */
function WidgetPreview({ publicId }: { publicId: string }) {
  useEffect(() => {
    const script = document.createElement('script');
    script.src = `/widget.js?preview=${Date.now()}`;
    script.dataset.agent = publicId;
    script.async = true;
    document.body.appendChild(script);
    return () => {
      script.remove();
      document.querySelectorAll(`[data-acruxcore-widget="${CSS.escape(publicId)}"]`).forEach((el) => el.remove());
    };
  }, [publicId]);
  return null;
}
