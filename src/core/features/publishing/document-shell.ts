import { z } from 'zod';
import readerBrand from '../../../ext/public-reader-brand.json';
import {embedActivationScript,embedActivationHash} from './embed-activation';
import { html } from './html';
import { publicDocumentStyles } from './document-styles';

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const parsedBrand = z.object({
  name: z.string().trim().min(1).max(80),
  homePath: z.string().regex(/^\/(?:p\/[A-Za-z0-9][A-Za-z0-9_/-]{0,199})?$/),
  accent: z.object({ light: hexColor, dark: hexColor }).strict().nullable(),
  footer: z.string().trim().min(1).max(200),
  signInLabel: z.string().trim().min(1).max(80),
}).strict().safeParse(readerBrand);
if (!parsedBrand.success) {
  throw new Error('Invalid src/ext/public-reader-brand.json', { cause: parsedBrand.error });
}
const brand = parsedBrand.data;
const accentStyles = brand.accent
  ? `:root{--accent:${brand.accent.light};--brand-ink:var(--accent)}[data-theme=dark]{--accent:${brand.accent.dark}}`
  : '';

export const publicDocumentHeaders = {
  'Content-Security-Policy': `default-src 'none'; img-src 'self'; media-src 'self'; frame-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; script-src '${embedActivationHash}'`,
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export const publicBrandHomePath = brand.homePath;

export function renderPublicBrand(homePath = '/') {
  return `<a class="public-brand" href="${html(homePath)}" aria-label="${html(brand.name)} home"><img src="/slate-mark.svg" width="34" height="34" alt=""><span>${html(brand.name)}</span></a>`;
}

export function publicDocumentShell({ title, theme, indexable = false, metadata = '', header, content, fullWidth = false }: {
  title: string; theme?: string; indexable?: boolean; metadata?: string; header: string; content: string; fullWidth?: boolean;
}) {
  return `<!doctype html><html lang="en" data-theme="${theme === 'dark' ? 'dark' : 'light'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="${indexable ? 'index,follow' : 'noindex,nofollow'}"><title>${html(title)} · ${html(brand.name)}</title><link rel="icon" href="/favicon.svg">${metadata}<style>${publicDocumentStyles}${accentStyles}</style></head><body>${header}<main class="public-main" data-full-width="${fullWidth}">${content}</main>${content.includes('data-slate-embed')?`<script>${embedActivationScript}</script>`:''}<footer class="public-footer">${html(brand.footer)}</footer></body></html>`;
}

export function renderUnavailablePublicDocument() {
  return publicDocumentShell({
    title: 'Page unavailable',
    header: `<header class="public-header"><div class="public-header-inner">${renderPublicBrand()}</div></header>`,
    content: `<section class="public-unavailable"><h1 class="page-title">This link is no longer available.</h1><p>The page may be private or its public access may have stopped. Ask the person who shared it for a current link.</p><a class="public-action" href="/signin">${html(brand.signInLabel)}</a></section>`,
  });
}
