import { useEffect } from 'react';
import { countWidgetPreview } from './widget-preview-open';

/**
 * Loads the real `/widget.js` on this page for one embed, and removes it again on unmount. The
 * chat button appears in the bottom-right corner; the API allows the dashboard's own origin, so
 * the preview works before the snippet is on any site. Messages run the agent like a visitor's.
 * While it is mounted, the new chat cards move left of the widget's corner.
 *
 * @param publicId - The embed's public id.
 * @returns Nothing visible of its own.
 */
export function WidgetPreview({ publicId }: { publicId: string }) {
  useEffect(() => {
    const script = document.createElement('script');
    script.src = `/widget.js?preview=${Date.now()}`;
    script.dataset.agent = publicId;
    script.async = true;
    document.body.appendChild(script);
    countWidgetPreview(1);
    return () => {
      countWidgetPreview(-1);
      script.remove();
      document.querySelectorAll(`[data-acruxcore-widget="${CSS.escape(publicId)}"]`).forEach((el) => el.remove());
    };
  }, [publicId]);
  return null;
}
