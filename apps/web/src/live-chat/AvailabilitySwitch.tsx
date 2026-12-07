import { useEffect, useRef, useState } from 'react';
import { usePresence, useSetAvailable } from '@/api/live-chat';
import { useAuth } from '@/auth/AuthContext';
import { cn } from '@/lib/cn';
import { Button } from '@/ui';
import { useLiveChatEnabled } from './useLiveChatEnabled';
import { useWaitingChats } from './useWaitingChats';

/** Shown once when the server, not the user, turned the switch off. */
export const AWAY_NOTICE = 'You were set to Away after 30 minutes without activity.';

/**
 * The header's Available / Away switch for live chat, with the number of chats waiting beside
 * it. Shown to owners, admins and editors, and only once an agent has live chat on. Turning it
 * on the first time asks for browser notification permission, so a waiting chat can be
 * announced while the tab is in the background. When the server sets the teammate Away after
 * 30 minutes without input, a dismissible notice says so.
 */
export function AvailabilitySwitch() {
  const { canWrite } = useAuth();
  const enabled = useLiveChatEnabled();
  if (!canWrite || !enabled) return null;
  return <Switch />;
}

function Switch() {
  const presence = usePresence();
  const setAvailable = useSetAvailable();
  const { count, more } = useWaitingChats();
  const [notice, setNotice] = useState(false);
  const on = presence.data?.me.available ?? false;
  const previous = useRef<boolean | undefined>(undefined);
  const turnedOffByUser = useRef(false);

  useEffect(() => {
    const current = presence.data?.me.available;
    if (current === undefined) return;
    if (previous.current === true && !current && !turnedOffByUser.current) setNotice(true);
    if (current) {
      turnedOffByUser.current = false;
      setNotice(false);
    }
    previous.current = current;
  }, [presence.data?.me.available]);

  function toggle() {
    const next = !on;
    if (next) {
      askNotificationPermission();
    } else {
      turnedOffByUser.current = true;
    }
    setNotice(false);
    setAvailable.mutate(next, {
      // The switch stayed on, so a later Away is the server's doing and must be explained.
      onError: () => {
        if (!next) turnedOffByUser.current = false;
      },
    });
  }

  return (
    <div className="relative flex items-center gap-1.5">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        disabled={presence.isLoading || setAvailable.isPending}
        onClick={toggle}
        title={on ? 'New live chats reach you. Click to go Away.' : 'Click to take live chats from website visitors.'}
        data-testid="availability-switch"
        className="flex items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-[12px] text-muted transition-colors hover:border-faint hover:text-ink disabled:opacity-60"
      >
        <span className={cn('h-2 w-2 rounded-full', on ? 'bg-ok' : 'bg-faint')} aria-hidden />
        {on ? 'Available' : 'Away'}
      </button>
      {count > 0 && (
        <span
          aria-label={`${count}${more ? '+' : ''} chats waiting`}
          title="Chats waiting for the team"
          className="rounded-full bg-accent px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-none text-accent-ink"
        >
          {count}
          {more ? '+' : ''}
        </span>
      )}
      {notice && (
        <div
          role="status"
          className="absolute right-0 top-full z-50 mt-2 flex w-72 items-start gap-2 rounded-lg border border-warn/45 bg-surface px-3.5 py-3 text-[13px] text-ink shadow-xl"
        >
          <span className="mt-1.5 h-2 w-2 flex-none rounded-full bg-warn" aria-hidden />
          <p className="min-w-0 flex-1">{AWAY_NOTICE}</p>
          <Button size="sm" variant="ghost" className="-my-1" onClick={() => setNotice(false)}>
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

/** Asks once: only while the browser has neither a yes nor a no on file. */
function askNotificationPermission(): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return;
  try {
    // Older Safari takes a callback and returns nothing.
    const asked = Notification.requestPermission() as Promise<NotificationPermission> | undefined;
    asked?.catch(() => undefined);
  } catch {
    // Some browsers throw outside a user gesture; the switch still works.
  }
}
