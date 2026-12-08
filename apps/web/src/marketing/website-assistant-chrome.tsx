import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getTheme, toggleTheme, type Theme } from '@/lib/theme';
import { useOptionalAuth } from '@/auth/auth-context-core';
import { BrandLockup } from './brand';
import { cssToStyle, DOCS, FooterLegalBar, Ic, MoonIcon, SunIcon } from './marketing-chrome';

/** Where the website setup starts in the app: the page that asks for the site's address. */
export const WEBSITE_SETUP_PATH = '/setup/website';

/**
 * Sign-up link for this page's calls to action. After sign-up the visitor lands on
 * the website setup instead of the developer checklist, including after the
 * verification email (the sign-up page carries `next` through it).
 */
export const WEBSITE_SIGNUP_PATH = `/signup?next=${encodeURIComponent(WEBSITE_SETUP_PATH)}`;

/** The page's own sections, as the header lists them. Ids match the sections on the page. */
const SECTION_LINKS: Array<{ label: string; hash: string }> = [
  { label: 'How it works', hash: 'setup' },
  { label: 'Live chat', hash: 'live-chat' },
  { label: 'Leads', hash: 'leads' },
  { label: 'Free plan', hash: 'free-plan' },
  { label: 'Questions', hash: 'faq' },
];

const LINK_STYLE = 'display:inline-flex;align-items:center;font-size:13.5px;color:var(--muted);font-weight:500;';
const ICON_BUTTON =
  'height:34px;width:34px;align-items:center;justify-content:center;border:1px solid var(--line);background:var(--surface);color:var(--muted);border-radius:8px;cursor:pointer;transition:border-color .15s,color .15s;';
const CTA =
  'display:inline-flex;align-items:center;height:34px;padding:0 15px;border-radius:8px;background:var(--accent);color:var(--accent-ink);font-size:13.5px;font-weight:650;border:1px solid var(--accent);transition:filter .15s;white-space:nowrap;';

/**
 * The header of the website assistant's landing page. It speaks to a site owner,
 * not a developer: the logo, the page's own sections, and one call to action that
 * starts the website setup. The LLMOps menus of {@link MarketingHeader} are left
 * out, because a visitor who came for a chatbot has no use for them; the footer
 * links back to the rest of the site.
 *
 * Below 900px the section links move into a burger panel, using the same classes
 * as the main header so the same breakpoints apply.
 *
 * @returns The rendered `<header>`.
 */
export function WebsiteAssistantHeader(): ReactNode {
  const [theme, setThemeState] = useState<Theme>(() => getTheme());
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname, hash } = useLocation();
  // null outside an AuthProvider (the static prerender build), which reads as signed out.
  const isAuthenticated = Boolean(useOptionalAuth()?.isAuthenticated);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname, hash]);

  const sectionLink = (item: { label: string; hash: string }): ReactNode => (
    <Link
      key={item.hash}
      to={{ hash: `#${item.hash}` }}
      onClick={() => setMenuOpen(false)}
      className="acx-hover-muted"
      style={cssToStyle(LINK_STYLE)}
    >
      {item.label}
    </Link>
  );

  return (
    <header
      style={cssToStyle(
        'position:sticky;top:0;z-index:50;backdrop-filter:blur(12px);background:color-mix(in oklch, var(--bg) 78%, transparent);border-bottom:1px solid var(--line);',
      )}
    >
      <nav
        aria-label="Main"
        className="acx-nav"
        style={cssToStyle('max-width:1160px;margin:0 auto;padding:14px 24px;display:flex;align-items:center;gap:24px;')}
      >
        <div style={cssToStyle('display:flex;align-items:center;gap:12px;flex:none;')}>
          <Link to="/" state={{ fromLogo: true }} className="acx-brand-link" style={cssToStyle('display:flex;align-items:center;')}>
            <BrandLockup height={23} className="acx-nav-wordmark" />
          </Link>
          <span aria-hidden="true" className="acx-wa-product-sep" style={cssToStyle('width:1px;height:18px;background:var(--line);')} />
          <Link
            to={{ hash: '' }}
            onClick={() => window.scrollTo({ top: 0 })}
            className="acx-wa-product"
            style={cssToStyle('font-size:14px;font-weight:650;color:var(--ink);white-space:nowrap;')}
          >
            Website assistant
          </Link>
        </div>

        <div className="acx-nav-links" style={cssToStyle('display:flex;align-items:center;gap:22px;flex:1;justify-content:center;')}>
          {SECTION_LINKS.map(sectionLink)}
        </div>

        <div style={cssToStyle('display:flex;align-items:center;gap:10px;flex:none;margin-left:auto;')}>
          <button
            type="button"
            onClick={() => setThemeState(toggleTheme())}
            aria-label="Toggle color theme"
            title="Toggle theme"
            className="acx-nav-theme acx-hover-faint"
            style={cssToStyle('display:inline-flex;' + ICON_BUTTON)}
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
          {isAuthenticated ? (
            <Link to={WEBSITE_SETUP_PATH} className="acx-nav-cta acx-hover-bright" style={cssToStyle(CTA)}>
              Set up my assistant
            </Link>
          ) : (
            <>
              <Link to="/login" className="acx-nav-signin acx-hover-muted" style={cssToStyle(LINK_STYLE + 'padding:0 6px;')}>
                Sign in
              </Link>
              <Link to={WEBSITE_SIGNUP_PATH} className="acx-nav-cta acx-hover-bright" style={cssToStyle(CTA)}>
                <span className="acx-wa-cta-long">Add to my website</span>
                <span className="acx-wa-cta-short">Start free</span>
              </Link>
            </>
          )}
          <button
            type="button"
            className="acx-nav-burger acx-hover-faint"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="acx-wa-mobile-nav"
            style={cssToStyle(ICON_BUTTON)}
          >
            <Ic size={17}>{menuOpen ? <path d="M18 6 6 18M6 6l12 12" /> : <path d="M3 6h18M3 12h18M3 18h18" />}</Ic>
          </button>
        </div>
      </nav>

      {menuOpen ? (
        <div
          id="acx-wa-mobile-nav"
          className="acx-nav-panel"
          style={cssToStyle('border-top:1px solid var(--line-soft);background:var(--surface);padding:14px 24px 20px;flex-direction:column;gap:16px;')}
        >
          {SECTION_LINKS.map(sectionLink)}
          <Link to="/pricing" className="acx-hover-muted" style={cssToStyle(LINK_STYLE)}>
            Pricing
          </Link>
          {isAuthenticated ? null : (
            <Link to="/login" className="acx-hover-muted" style={cssToStyle(LINK_STYLE)}>
              Sign in
            </Link>
          )}
        </div>
      ) : null}
    </header>
  );
}

/** The footer's link columns: help for a site owner, then the way back to the rest of the site. */
const FOOTER_COLS: Array<{ title: string; links: Array<{ label: string; to?: string; href?: string }> }> = [
  {
    title: 'Website assistant',
    links: [
      { label: 'Setup guide', href: DOCS.websiteAssistant },
      { label: 'Live chat guide', href: DOCS.liveChat },
      { label: 'Lead capture guide', href: DOCS.agentLeads },
      { label: 'Pricing', to: '/pricing' },
    ],
  },
  {
    title: 'AcruxCore',
    links: [
      { label: 'Home', to: '/' },
      { label: 'RAG agents for developers', to: '/features/agents' },
      { label: 'The LLMOps platform', to: '/platform' },
      { label: 'About', to: '/about' },
    ],
  },
];

/**
 * The footer of the website assistant's landing page: a line on what the assistant
 * is, the guides a site owner reads next, links back to the rest of AcruxCore for
 * anyone who came for the developer platform, and the shared legal row.
 *
 * @returns The rendered `<footer>`.
 */
export function WebsiteAssistantFooter(): ReactNode {
  const linkStyle = cssToStyle('font-size:13.5px;color:var(--muted);');
  return (
    <footer style={cssToStyle('border-top:1px solid var(--line);background:var(--surface);')}>
      <div
        style={cssToStyle(
          'max-width:1160px;margin:0 auto;padding:clamp(36px,5vw,52px) 24px 28px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:32px;',
        )}
      >
        <div style={cssToStyle('min-width:220px;')}>
          <Link to="/" state={{ fromLogo: true }} className="acx-brand-link" style={cssToStyle('display:flex;align-items:center;margin-bottom:14px;')}>
            <BrandLockup height={22} />
          </Link>
          <p style={cssToStyle('font-size:13.5px;color:var(--faint);margin:0;max-width:34ch;line-height:1.6;')}>
            An AI chatbot for your website that answers from your pages, hands visitors to your team and keeps their
            details when nobody is free.
          </p>
        </div>
        {FOOTER_COLS.map((col) => (
          <div key={col.title}>
            <p style={cssToStyle('font-size:13px;color:var(--ink);font-weight:650;margin:0 0 14px;')}>{col.title}</p>
            <ul style={cssToStyle('list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px;')}>
              {col.links.map((link) => (
                <li key={link.label}>
                  {link.to ? (
                    <Link to={link.to} className="acx-hover-muted" style={linkStyle}>
                      {link.label}
                    </Link>
                  ) : (
                    <a href={link.href} target="_blank" rel="noreferrer" className="acx-hover-muted" style={linkStyle}>
                      {link.label}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <FooterLegalBar />
    </footer>
  );
}
