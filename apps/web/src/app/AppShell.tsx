import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { AnswerLimitBanner } from '@/plan/AnswerLimitBanner';
import { FreeModelsPausedBanner } from '@/plan/FreeModelsPausedBanner';
import { usePlan } from '@/plan/usePlan';
import { usePresenceHeartbeat } from '@/live-chat/usePresenceHeartbeat';
import { NewChatCards } from '@/live-chat/NewChatCards';

/**
 * Authenticated app frame: fixed sidebar + top bar, scrollable content. The free plan's two
 * account-wide notices (answers used up, free models paused) sit above every page, and the
 * new live chat cards float bottom right on every page.
 */
export function AppShell() {
  const { plan } = usePlan();
  usePresenceHeartbeat();
  return (
    <div className="flex h-screen w-full overflow-hidden">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1120px] px-7 py-6">
            <FreeModelsPausedBanner />
            {plan && <AnswerLimitBanner plan={plan} />}
            <Outlet />
          </div>
        </main>
      </div>
      <NewChatCards />
    </div>
  );
}
