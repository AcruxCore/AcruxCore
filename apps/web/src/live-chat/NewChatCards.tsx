import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { usePresence, useTakeChat } from '@/api/live-chat';
import type { ChatListItem, LiveChatEvent } from '@/api/live-chat';
import { useAuth } from '@/auth/AuthContext';
import { useWidgetPreviewOpen } from '@/agents/widget-preview-open';
import { Button } from '@/ui';
import { playChatSound } from './chat-sound';
import { waitedFor } from './chat-time';
import { takeErrorMessage } from './take-error';
import { useLiveChatEnabled } from './useLiveChatEnabled';
import { useLiveChatEvents } from './useLiveChatEvents';
import { useWaitingChats } from './useWaitingChats';

/**
 * Right offset while a widget preview is open: the widget's panel (370px wide, 20px from the
 * edge) plus a 16px gap, so neither its chat button nor its panel covers a card's buttons.
 */
const BESIDE_PREVIEW = 'right-[406px]';

/** Path of the Live chat page, where the cards would only repeat its Waiting list. */
const LIVE_CHAT_PATH = '/live-chat';

/**
 * The new chat cards, bottom right on every dashboard page: one per waiting chat, stacked, with
 * the agent, the reason, the visitor's last message, a running wait timer, **Take** and
 * **Dismiss**. Dismissing hides a card for this teammate only; the chat stays in the queue.
 * A new waiting chat also plays a short sound and, while the tab is in the background, shows a
 * browser notification (both only while the teammate is Available). Mount once, in the app shell.
 * Renders nothing for viewers, on the Live chat page, or when no agent has live chat on.
 */
export function NewChatCards() {
  const { canWrite } = useAuth();
  const enabled = useLiveChatEnabled();
  if (!canWrite || !enabled) return null;
  return <Cards />;
}

/** Take failures after which the chat can no longer be taken: the card keeps only Dismiss. */
const FINAL_TAKE_ERRORS = new Set(['HANDOVER_ALREADY_TAKEN', 'HANDOVER_ENDED']);

/**
 * One wait of one chat. Return to queue keeps the handover id and sets a new `requestedAt`, so a
 * card dismissed or lost during an earlier wait shows again for the new one.
 */
function waitKey(c: ChatListItem): string {
  return `${c.handoverId}@${c.requestedAt}`;
}

/** A card that can no longer be taken stays, with its reason, until dismissed: the queue may drop it first. */
interface Failed {
  chat: ChatListItem;
  message: string;
}

function Cards() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { chats } = useWaitingChats();
  const presence = usePresence();
  const take = useTakeChat();
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [failed, setFailed] = useState<Record<string, Failed>>({});
  // A failure the teammate can fix (go Available, retry), shown on a card that keeps Take.
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [taking, setTaking] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const previewOpen = useWidgetPreviewOpen();
  const available = useRef(false);
  available.current = presence.data?.me.available ?? false;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useLiveChatEvents((e: LiveChatEvent) => {
    if (e.type !== 'chat.waiting' || !available.current) return;
    playChatSound();
    if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(`${e.agent}: a visitor wants a person`, { body: e.lastVisitorMessage ?? e.reason, tag: e.handoverId });
      n.onclick = () => {
        window.focus();
        navigate(`${LIVE_CHAT_PATH}?chat=${e.handoverId}`);
        n.close();
      };
    }
  });

  if (pathname === LIVE_CHAT_PATH) return null;

  const shown = chats.filter((c) => !dismissed.has(waitKey(c)) && !failed[waitKey(c)]);
  // A lost card whose chat is waiting again (same handover, new wait) gives way to the new card.
  const requeued = new Set(shown.map((c) => c.handoverId));
  const cards: Array<{ chat: ChatListItem; error: string | null }> = [
    ...Object.values(failed)
      .filter((f) => !dismissed.has(waitKey(f.chat)) && !requeued.has(f.chat.handoverId))
      .map((f) => ({ chat: f.chat, error: f.message })),
    ...shown.map((c) => ({ chat: c, error: null })),
  ];
  const final = new Set(Object.keys(failed));
  if (cards.length === 0) return null;

  async function onTake(c: ChatListItem) {
    setTaking(c.handoverId);
    setErrors(({ [c.handoverId]: _old, ...rest }) => rest);
    try {
      await take.mutateAsync(c.handoverId);
      navigate(`${LIVE_CHAT_PATH}?chat=${c.handoverId}`);
    } catch (err) {
      const message = takeErrorMessage(err);
      if (err instanceof ApiError && FINAL_TAKE_ERRORS.has(err.code)) {
        setFailed((f) => ({ ...f, [waitKey(c)]: { chat: c, message } }));
      } else {
        setErrors((e) => ({ ...e, [c.handoverId]: message }));
      }
    } finally {
      setTaking(null);
    }
  }

  return (
    <div className={`pointer-events-none fixed bottom-4 ${previewOpen ? BESIDE_PREVIEW : 'right-4'} z-50 flex max-h-[calc(100vh-6rem)] w-80 flex-col-reverse gap-2 overflow-y-auto`} aria-label="New chats">
      {cards.map(({ chat: c, error }) => (
        <div
          key={waitKey(c)}
          role="status"
          data-testid="new-chat-card"
          className="pointer-events-auto flex flex-col gap-2 rounded-lg border border-accent/45 bg-surface px-3.5 py-3 text-[13px] shadow-xl"
        >
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 flex-none rounded-full bg-accent" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-medium text-ink">{c.agentName}</span>
            <span className="flex-none font-mono text-[11.5px] text-faint">Waiting {waitedFor(c.requestedAt, now)}</span>
          </div>
          {c.reason && <p className="text-[12.5px] text-muted">{c.reason}</p>}
          {c.lastVisitorMessage && <p className="line-clamp-2 text-[12.5px] text-ink">“{c.lastVisitorMessage}”</p>}
          {(error ?? errors[c.handoverId]) && <p className="text-[12.5px] text-danger">{error ?? errors[c.handoverId]}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDismissed((d) => new Set(d).add(waitKey(c)));
                setFailed(({ [waitKey(c)]: _gone, ...rest }) => rest);
              }}
            >
              Dismiss
            </Button>
            {!final.has(waitKey(c)) && (
              <Button size="sm" variant="primary" disabled={taking !== null} onClick={() => void onTake(c)}>
                {taking === c.handoverId ? 'Taking…' : 'Take'}
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
