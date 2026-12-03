import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../../../shared/errors';
import { loadAuthConfig } from '../../../shared/auth/auth.config';
import { originAllowed } from '../embed-domains';
import { EmbedRepository, type PublicEmbed } from '../embed.repository';

const embeds = new EmbedRepository();

/**
 * The dashboard's own origins. The team previews the widget from its agent's page, so these
 * are allowed for every embed without being listed.
 */
function dashboardOrigins(): string[] {
  const cfg = loadAuthConfig();
  return [cfg.appUrl, ...cfg.extraTrustedOrigins].map((u) => {
    try {
      return new URL(u).origin;
    } catch {
      return '';
    }
  });
}

/** @returns The origin of a Referer header, or '' when absent or malformed. */
function refererOrigin(referer: string | undefined): string {
  if (!referer) return '';
  try {
    return new URL(referer).origin;
  } catch {
    return '';
  }
}

/**
 * The first check on every public widget route. It loads the embed onto
 * `res.locals.embed`, refuses an unknown or turned-off embed and an origin that is not
 * allowed, and sets the CORS headers for an allowed one. It answers a preflight itself.
 *
 * The CORS headers are what stop a page on another site: its browser sends no request
 * after a refused preflight. A script outside a browser can send any `Origin`, so the
 * per-IP limit and the daily cap are the real bound on cost.
 *
 * @throws {AppError} 404 `EMBED_NOT_FOUND` for an unknown or turned-off embed or a deleted agent.
 * @throws {AppError} 403 `ORIGIN_NOT_ALLOWED` for a missing or unlisted origin.
 */
export async function embedCors(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const embed: PublicEmbed | null = await embeds.findByPublicId(req.params.publicId ?? '');
    if (!embed || !embed.enabled || embed.agent.deletedAt) {
      throw new AppError('This widget does not exist or is turned off.', 404, 'EMBED_NOT_FOUND');
    }
    const origin = req.get('origin');
    // A browser sends no Origin on a same-origin GET. The API shares its origin with the
    // dashboard, so that is the team previewing the widget on its agent's page. Browsers
    // send Sec-Fetch-Site only to secure origins, so a dashboard on plain HTTP (a LAN
    // self-host) is recognised by its Referer instead.
    const sameOrigin = !origin && (req.get('sec-fetch-site') === 'same-origin' || dashboardOrigins().includes(refererOrigin(req.get('referer'))));
    if (!sameOrigin && (!origin || !(originAllowed(origin, embed.allowedDomains) || dashboardOrigins().includes(origin)))) {
      throw new AppError('This website is not allowed to use this widget.', 403, 'ORIGIN_NOT_ALLOWED');
    }
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Acrux-Visitor');
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
    res.locals.embed = embed;
    next();
  } catch (err) {
    next(err);
  }
}
