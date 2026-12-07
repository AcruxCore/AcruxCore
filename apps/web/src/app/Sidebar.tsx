import { Link, NavLink } from 'react-router-dom';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { useAuth } from '@/auth/AuthContext';
import { useConnections } from '@/api';
import { BrandMark } from '@/marketing/brand';
import { useLiveChatEnabled } from '@/live-chat/useLiveChatEnabled';
import { useWaitingChats } from '@/live-chat/useWaitingChats';

/** Hover text on a locked item; the legend under the nav says the same in words. */
const LOCK_HINT = 'Needs a stored provider key of your own. Calls your app makes directly with its own key do not reach this page.';

function Item({ to, icon, locked, badge, children }: { to: string; icon: ReactNode; locked?: boolean; badge?: ReactNode; children: ReactNode }) {
  return (
    <NavLink
      to={to}
      title={locked ? LOCK_HINT : undefined}
      data-locked={locked ? 'true' : undefined}
      className={({ isActive }) =>
        cn(
          'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors',
          isActive
            ? 'bg-elevated text-ink'
            : 'text-muted hover:bg-elevated hover:text-ink',
        )
      }
    >
      <span className="flex-none opacity-80">{icon}</span>
      {children}
      {badge}
      {locked && <LockIcon />}
    </NavLink>
  );
}

const ic = (path: ReactNode) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {path}
  </svg>
);

function LockIcon() {
  return (
    <span className="ml-auto flex-none text-faint" aria-label="needs a stored provider key of your own" role="img">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
    </span>
  );
}

/** The Live chat item's count of waiting chats; nothing until an agent has live chat on. */
function LiveChatBadge() {
  const enabled = useLiveChatEnabled();
  return enabled ? <WaitingCount /> : null;
}

function WaitingCount() {
  const { count, more } = useWaitingChats();
  if (count === 0) return null;
  return (
    <span
      aria-label={`${count}${more ? '+' : ''} chats waiting`}
      className="ml-auto flex-none rounded-full bg-accent px-1.5 py-0.5 font-mono text-[10.5px] font-semibold leading-none text-accent-ink"
    >
      {count}
      {more ? '+' : ''}
    </span>
  );
}

/**
 * Left navigation rail: brand + primary sections.
 *
 * A team with no provider key of its own (one that calls its provider directly, BYO, or one
 * on the free plan's models only) sees a lock on the items that do nothing for it: the Playground and judge
 * rules call a model from AcruxCore's servers, and usage, virtual keys and
 * budgets only cover calls through the gateway. Datasets stay unlocked because
 * local experiments run without a stored key. The locks stay on while the
 * credentials query loads or fails, so they never disappear and come back.
 */
export function Sidebar() {
  const { canManageTeam } = useAuth();
  const connections = useConnections();
  // Any key of the team's own counts, tested or not, the same rule as onboarding's credential
  // step. The free plan's connection is ours and reaches none of these pages. Whether a key has
  // passed its test decides only the plan (GET /plan), never these locks: keys saved before the
  // key test existed are untested and must not lock a working team out.
  // Still loading or failed counts as locked: the icons stay put, and an unlocked team sees them
  // go only once its own key is on the list.
  const locked = !connections.data?.some((c) => !c.managed);

  return (
    <aside className="flex w-[232px] flex-none flex-col border-r border-line bg-surface p-3">
      <Link
        to="/"
        state={{ fromLogo: true }}
        aria-label="acruxcore home"
        className="flex flex-none items-center gap-2.5 rounded-md px-2 pb-4 pt-1.5 transition-opacity hover:opacity-80"
      >
        <span className="text-accent"><BrandMark size={20} /></span>
        <span className="text-[15px] font-semibold tracking-tight">acruxcore</span>
      </Link>

      <nav className="scroll-slim flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-1">
      <div className="px-2 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-faint">
        Workspace
      </div>
      <Item to="/getting-started" icon={ic(<><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>)}>
        Get started
      </Item>
      <Item to="/prompts" icon={ic(<><path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h10" /></>)}>
        Prompts
      </Item>
      {/* Beside Prompts, not under Gateway. A tool is something you author, and the
          gateway is only one of the things that can call it — filing it under Gateway
          sent people looking for the catalog in the wrong half of the sidebar. Usage
          numbers are a tab on this page rather than a nav entry of their own. */}
      <Item to="/tools" icon={ic(<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.4 2.4-2-2 2.4-2.4Z" />)}>
        Tools
      </Item>
      <Item to="/agents" icon={ic(<><rect x="5" y="8" width="14" height="11" rx="2" /><path d="M12 4v4" /><circle cx="12" cy="4" r="1" /><path d="M9 13h.01" /><path d="M15 13h.01" /></>)}>
        Agents
      </Item>
      <Item
        to="/live-chat"
        badge={<LiveChatBadge />}
        icon={ic(<><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12Z" /><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" /></>)}
      >
        Live chat
      </Item>
      <Item to="/knowledge" icon={ic(<><path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2Z" /><path d="M4 19V5" /><path d="M8 7h6" /></>)}>
        Knowledge
      </Item>
      <Item to="/team" icon={ic(<><circle cx="9" cy="8" r="3" /><path d="M2 20a7 7 0 0 1 14 0" /><path d="M17 5a3 3 0 0 1 0 6" /><path d="M22 20a6 6 0 0 0-4-5.6" /></>)}>
        Team
      </Item>
      {/* Owner/admin only: the endpoint behind it returns 403 for everyone else,
          so showing the link to an editor would only advertise a dead end. */}
      {canManageTeam && (
        <Item to="/team/audit" icon={ic(<><path d="M9 12h6" /><path d="M9 16h4" /><path d="M14 3v4h4" /><path d="M15 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7Z" /></>)}>
          Audit trail
        </Item>
      )}
      <Item to="/account" icon={ic(<><circle cx="12" cy="12" r="9" /><path d="m21 7-8 8-4-4" /></>)}>
        Account &amp; keys
      </Item>

      <div className="mt-4 px-2 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-faint">
        Gateway
      </div>
      <Item to="/gateway/playground" locked={locked} icon={ic(<><path d="M12 2v4" /><path d="m4.9 4.9 2.8 2.8" /><path d="M2 12h4" /><path d="M18 12h4" /><path d="m16.3 7.7 2.8-2.8" /><circle cx="12" cy="14" r="4" /></>)}>
        Playground
      </Item>
      <Item to="/gateway/usage" locked={locked} icon={ic(<><path d="M3 3v18h18" /><path d="m7 15 3-4 3 2 4-6" /></>)}>
        Usage
      </Item>
      <Item to="/gateway/connections" icon={ic(<><rect x="2" y="7" width="20" height="10" rx="2" /><path d="M6 12h.01M12 12h.01" /></>)}>
        Credentials
      </Item>
      <Item to="/gateway/secrets" icon={ic(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>)}>
        Secrets
      </Item>
      <Item to="/gateway/models" icon={ic(<><path d="M12 2 2 7l10 5 10-5-10-5Z" /><path d="m2 17 10 5 10-5" /><path d="m2 12 10 5 10-5" /></>)}>
        Models
      </Item>
      <Item to="/gateway/keys" locked={locked} icon={ic(<><circle cx="7.5" cy="15.5" r="3.5" /><path d="m10 13 8-8" /><path d="m14 5 3 3" /><path d="m18 9 2-2" /></>)}>
        Virtual keys
      </Item>
      <Item to="/gateway/budgets" locked={locked} icon={ic(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>)}>
        Budgets
      </Item>

      <div className="mt-4 px-2 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-faint">
        Observability
      </div>
      <Item to="/traces" icon={ic(<path d="M4 6h16M4 12h10M4 18h7" />)}>
        Traces
      </Item>
      <Item to="/sessions" icon={ic(<path d="M4 6h16v12H4z" />)}>
        Sessions
      </Item>
      <Item to="/observability" icon={ic(<path d="M4 18V8M10 18V4M16 18v-6" />)}>
        Dashboards
      </Item>
      <Item to="/observability/feedback" icon={ic(<><path d="M20 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" /></>)}>
        Feedback
      </Item>
      <Item to="/observability/settings" icon={ic(<circle cx="12" cy="12" r="3" />)}>
        Settings
      </Item>

      <div className="mt-4 px-2 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-faint">
        Evaluations
      </div>
      <Item to="/evaluations" icon={ic(<><path d="M9 11V7a3 3 0 0 1 6 0v4" /><rect x="5" y="11" width="14" height="10" rx="2" /></>)}>
        Datasets
      </Item>
      <Item to="/evaluations/rules" locked={locked} icon={ic(<><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></>)}>
        Rules
      </Item>
      </nav>

      {locked && (
        <Link
          to="/gateway/connections"
          className="mt-2 flex flex-none items-start gap-2 rounded-md border border-line px-2.5 py-2 text-[11.5px] leading-snug text-muted transition-colors hover:bg-elevated hover:text-ink"
          data-testid="sidebar-lock-legend"
        >
          <span className="mt-[2px]"><LockIcon /></span>
          <span>Locked items need a stored provider key of your own. Add one under Credentials.</span>
        </Link>
      )}
    </aside>
  );
}
