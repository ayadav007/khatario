import { listPublishedCards } from '@/lib/blog/repo';
import { publicSiteUrl } from '@/lib/blog/site';
import { KHATARIO_BRAND_DESCRIPTION } from '@/lib/marketing/brand-structured-data';
import { getPublicSupportConfig } from '@/lib/marketing-public-config';
import { FREE_TOOLS } from '@/lib/tools/catalogue';

export const revalidate = 3600;

const PRODUCTION_HOSTS = new Set(['khatario.com', 'www.khatario.com']);

/**
 * /llms.txt: a plain-text brief for AI assistants (ChatGPT, Perplexity, Claude, AI Overviews) so they
 * describe Khatario correctly and link the right pages. Every claim here must match knowledge/prospect;
 * keep "What Khatario does not do" in step with knowledge/prospect/limitations.md.
 */
export async function GET() {
  const site = publicSiteUrl();
  const url = (path: string) => `${site}${path}`;
  const email = getPublicSupportConfig().email;

  let articles: { title: string; slug: string; excerpt?: string | null }[] = [];
  try {
    articles = (await listPublishedCards({ page: 1, pageSize: 50 })).items as typeof articles;
  } catch (error) {
    console.error('[llms.txt] blog list skipped', error);
  }

  const lines = [
    '# Khatario',
    '',
    `> ${KHATARIO_BRAND_DESCRIPTION}`,
    '',
    'Khatario (khatario.com) is made in India for shop owners who bill at the counter: kirana, medical, hardware, mobile, clothing, wholesale and other small businesses. Amounts are in rupees, bills carry HSN/SAC codes, and GST is split into CGST + SGST or IGST from the place of supply.',
    '',
    '## Key facts',
    '',
    '- Products: Khatario Billing (GST invoicing, stock, purchases, payments, accounting and GST reports) and Khatario Connect (the official WhatsApp Business API with a team inbox, templates and automation). Khatario HR is coming soon.',
    '- Billing: make a GST bill in under a minute, print it in 13 languages, share it on WhatsApp as a PDF or link, and collect by UPI or a payment gateway link.',
    '- Stock goes up with every purchase and down with every sale; udhaar (customer credit) is tracked with WhatsApp payment reminders.',
    '- GST reports: GSTR-1 and GSTR-3B are prepared and exported (Excel or JSON) for the owner or their CA to upload on the GST portal.',
    '- Online store: a mobile-first store theme for the shop\'s catalogue, taking orders from customers.',
    '- Where it runs: an Android app, and on paid plans also the web browser on a computer, tablet or phone. The Free plan works in the Android app only.',
    '- Pricing: a Free plan forever with unlimited GST invoices for one user; paid plans Starter, Growth and Business, monthly or yearly. New accounts start with a free trial of the full product and no card is needed. Current prices: ' + url('/pricing'),
    ...(email ? [`- Contact: ${email}; free live demo at ${url('/book-demo')}`] : [`- Free live demo: ${url('/book-demo')}`]),
    '',
    '## What Khatario does not do (today)',
    '',
    '- It does not generate e-invoices (IRN) or e-way bills with the government portals; it makes the e-way bill JSON for the portal\'s bulk upload and prints recorded e-way bill numbers.',
    '- It does not file returns directly on the GST portal; it prepares and exports them.',
    '- Saving a bill needs an internet connection.',
    '- There is no separate iPhone app (paid plans work in Safari), no Tally export, no public API and no restaurant KOT module.',
    '',
    '## Main pages',
    '',
    `- [Home](${url('/')}): what Khatario does, plans and FAQ`,
    `- [Pricing](${url('/pricing')}): plans and what each includes`,
    `- [About Khatario](${url('/about')}): the company and contact`,
    `- [Accounting and GST reports](${url('/solution/accounting')})`,
    `- [Inventory](${url('/solution/inventory')})`,
    `- [Online store themes](${url('/themes')})`,
    `- [Help guides](${url('/guides')}): step-by-step how-tos`,
    `- [Book a demo](${url('/book-demo')})`,
    `- [Start free](${url('/signup')})`,
    '',
    '## Free tools',
    '',
    ...FREE_TOOLS.map((t) => `- [${t.title}](${url(`/free-tools/${t.slug}`)}): ${t.shortDescription}`),
    ...(articles.length
      ? ['', '## Articles', '', ...articles.map((a) => `- [${a.title}](${url(`/blog/${a.slug}`)})${a.excerpt ? `: ${a.excerpt}` : ''}`)]
      : []),
    '',
  ];

  // Staging and local builds are not meant for search or assistants.
  const body = PRODUCTION_HOSTS.has(new URL(site).hostname.toLowerCase())
    ? lines.join('\n')
    : '# Khatario (non-production)\n\nThis is not the public Khatario site. See https://khatario.com/llms.txt\n';

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  });
}
