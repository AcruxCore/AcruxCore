import { useEffect } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/ui';
import { AuthLayout } from './AuthLayout';
import { safeNext } from './next-param';

/** The website setup's path; a `next` that starts here gets the website wording. */
const WEBSITE_SETUP_PATH = '/setup/website';

/**
 * Landing page after email verification. The verification email links here via
 * the Better Auth `callbackURL` param — the server has already set the session
 * cookie before the redirect arrives, so this page only needs to confirm the
 * session and present a friendly welcome with a path into the dashboard.
 *
 * When sign-up started from a page that named where to go next (the `next` param,
 * carried through the email by `welcomeCallback`), the button goes there. Someone
 * who signed up from the website assistant's page is sent to the website setup
 * and told so, rather than to the developer checklist.
 */
export function WelcomePage() {
  const { isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawNext = searchParams.get('next');
  const next = rawNext ? safeNext(rawNext) : null;
  const forWebsite = next?.startsWith(WEBSITE_SETUP_PATH) ?? false;

  useEffect(() => {
    if (isAuthenticated) {
      // No-op — the user sees the welcome card; they navigate manually.
    }
  }, [isAuthenticated]);

  if (isLoading) {
    return (
      <AuthLayout title="Welcome to acruxcore" subtitle="Setting up your account…" footer={null}>
        <div className="flex justify-center py-4">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
        </div>
      </AuthLayout>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to={next ? `/login?next=${encodeURIComponent(next)}` : '/login'} replace />;
  }

  return (
    <AuthLayout
      title="Welcome to acruxcore"
      subtitle="Your account is ready. Start building with AI."
      footer={
        <Link to="/login" className="text-accent hover:underline">
          Back to sign in
        </Link>
      }
    >
      <div className="flex flex-col items-center gap-4 text-center">
        {forWebsite ? (
          <p className="text-[13px] text-muted">
            Next, give us your website’s address. AcruxCore reads its pages and builds your assistant.
          </p>
        ) : next ? null : (
          <p className="text-[13px] text-muted">
            Four short steps take you from here to your first traced LLM call: connect a provider,
            add a model, create a key, and send a request.
          </p>
        )}
        <Button variant="primary" className="w-full" onClick={() => navigate(next ?? '/getting-started')}>
          {forWebsite ? 'Set up my website assistant' : next ? 'Continue' : 'Get started'}
        </Button>
      </div>
    </AuthLayout>
  );
}
