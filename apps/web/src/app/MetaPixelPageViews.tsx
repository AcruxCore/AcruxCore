import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { trackPageView } from '@/lib/meta-pixel';

/**
 * Counts each client-side page change for the Meta Pixel. The app is a
 * single-page app, so the browser loads the page once and the pixel would
 * otherwise see one view per visit. Renders nothing; a no-op until the visitor
 * accepts ad measurement.
 *
 * @returns `null`.
 */
export function MetaPixelPageViews(): null {
  const { pathname } = useLocation();
  useEffect(() => {
    trackPageView(pathname);
  }, [pathname]);
  return null;
}
