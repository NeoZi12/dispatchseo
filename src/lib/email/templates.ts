// The HTML of the emails a site owner gets (first-article-email.ts,
// free-gate.ts's pause warning). Pure string builders, no database and no
// secrets, so the dev preview (/email-preview) renders exactly what ships.
//
// EMAIL HTML IS NOT WEB HTML. Tables for layout, every style inline, ~600px
// wide, no SVG (Gmail strips it), no external CSS, no script. The dispatcher
// arrives as PNG/GIF files from public/email/, drawn from the site's own pixel
// grids by scripts/render-email-art.mjs; every picture has alt text and the
// email reads complete with images blocked. The <style> block only adds dark
// mode for the clients that honour it (Apple Mail, Outlook.com); everyone
// else gets the inline light baseline, and the art sits on its own dark panel
// with transparent corners, so it looks the same on either background.
//
// The art's file names carry a version (Gmail's image proxy caches forever):
// re-render with a new ART_VERSION in the script, then update EMAIL_ART.

export const EMAIL_ART = {
  live: "/email/desk-live-v1.gif",
  asleep: "/email/desk-asleep-v1.gif",
  dispatcher: "/email/dispatcher-v1.png",
  mark: "/dispatch-mark.png",
} as const;

/** The sender line at the foot of every owner email: who sent it and where
 *  to reach them. Same operator as the terms (src/app/terms/page.tsx). */
const SENDER = "Sent by DispatchSEO, run by Neo Zino, Israel";
const SUPPORT = "support@dispatchseo.com";

const FONT = `'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif`;

// Light baseline (inline) and the dark overrides (the <style> block).
const C = {
  page: "#f2f0f7",
  card: "#ffffff",
  line: "#e7e3f1",
  ink: "#17141f",
  body: "#4a4658",
  mute: "#7b7690",
  violet: "#7c3aed",
  violetText: "#6d28d9",
  green: "#22c55e",
  clay: "#d97757",
};

const DARK_CSS =
  `:root{color-scheme:light dark;supported-color-schemes:light dark}` +
  `@media (prefers-color-scheme:dark){` +
  `.e-page{background:#0f0d15!important}` +
  `.e-card{background:#211d2e!important;border-color:#332e45!important}` +
  `.e-sub{background:#2a2539!important;border-color:#3b3550!important}` +
  `.e-ink{color:#f4f2fa!important}` +
  `.e-body{color:#c9c4d8!important}` +
  `.e-mute{color:#8f89a3!important}` +
  `.e-link{color:#b79cff!important}` +
  `.e-rule{border-color:#332e45!important}` +
  `.e-track{background:#45405a!important}` +
  `}` +
  // Outlook.com's dark mode rewrites colours and tags the body with these.
  `[data-ogsc] .e-ink{color:#f4f2fa!important}` +
  `[data-ogsc] .e-body{color:#c9c4d8!important}` +
  `[data-ogsc] .e-mute{color:#8f89a3!important}` +
  `[data-ogsc] .e-link{color:#b79cff!important}` +
  `[data-ogsb] .e-page{background:#0f0d15!important}` +
  `[data-ogsb] .e-card{background:#211d2e!important}` +
  `[data-ogsb] .e-sub{background:#2a2539!important}` +
  // Narrow screens: tighter card padding, smaller headline.
  `@media (max-width:480px){.e-pad{padding-left:20px!important;padding-right:20px!important}.e-h1{font-size:25px!important}.e-step{display:block!important;width:100%!important;padding:0 0 14px!important}.e-track-cell{display:none!important}}`;

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** An absolute URL for an asset path, for the image src attributes. */
function asset(base: string, path: string): string {
  return path.startsWith("http") ? path : `${base.replace(/\/+$/, "")}${path}`;
}

// ---- pieces -----------------------------------------------------------------

/** The bulletproof button: the cell carries the colour (Outlook keeps a
 *  bgcolor when it drops the gradient and the padding on the link), the link
 *  carries the padding everywhere else, so the whole button is clickable. */
function button(href: string, label: string, tone: "violet" | "green" = "violet"): string {
  // Green only where the button releases something ("go"), e.g. Publish.
  const [solid, grad] = tone === "green" ? ["#059669", "#047857 0%,#10b981 100%"] : [C.violet, "#6d28d9 0%,#9333ea 100%"];
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td align="center" bgcolor="${solid}" style="border-radius:12px;background-color:${solid};background-image:linear-gradient(135deg,${grad})">` +
    `<a href="${esc(href)}" target="_blank" style="display:block;padding:16px 24px;font-family:${FONT};font-size:17px;font-weight:700;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:12px">${esc(label)}</a>` +
    `</td></tr></table>`
  );
}

/** The dispatcher's own line at the bottom, under a hairline. */
function signoff(base: string, quote: string, link: { href: string; label: string }): string {
  return (
    `<tr><td class="e-pad" style="padding:8px 40px 36px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td class="e-rule" style="border-top:1px solid ${C.line};padding-top:24px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td valign="top" width="48" style="width:48px;padding-right:16px">` +
    `<img src="${esc(asset(base, EMAIL_ART.dispatcher))}" width="48" height="48" alt="" style="display:block;width:48px;height:48px;border:0;image-rendering:pixelated">` +
    `</td>` +
    `<td valign="top" style="font-family:${FONT}">` +
    `<p class="e-ink" style="margin:0 0 6px;font-size:16px;line-height:1.5;color:${C.ink}">&ldquo;${esc(quote)}&rdquo;</p>` +
    `<p class="e-mute" style="margin:0;font-size:14px;line-height:1.5;color:${C.mute}">Your dispatcher &nbsp;&middot;&nbsp; <a class="e-link" href="${esc(link.href)}" target="_blank" style="color:${C.violetText};font-weight:600;text-decoration:none">${esc(link.label)}</a></p>` +
    `</td></tr></table>` +
    `</td></tr></table>` +
    `</td></tr>`
  );
}

/** The page around every email: preheader, brand line, the card, the note. */
function shell(v: { base: string; title: string; preheader: string; hero: { src: string; alt: string }; rows: string; note: string; stopUrl?: string | null }): string {
  const mark = asset(v.base, EMAIL_ART.mark);
  return (
    `<!doctype html><html lang="en" xmlns="http://www.w3.org/1999/xhtml"><head>` +
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">` +
    `<meta name="x-apple-disable-message-reformatting">` +
    `<title>${esc(v.title)}</title><style>${DARK_CSS}</style></head>` +
    `<body class="e-page" style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%">` +
    // The inbox preview line, hidden in the email itself.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(v.preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>` +
    `<table role="presentation" class="e-page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background:${C.page}"><tr><td align="center" style="padding:28px 12px 40px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">` +
    // brand line
    `<tr><td style="padding:0 8px 16px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td valign="middle" style="padding-right:10px"><img src="${esc(mark)}" width="15" height="24" alt="" style="display:block;width:15px;height:24px;border:0"></td>` +
    `<td valign="middle" class="e-ink" style="font-family:${FONT};font-size:16px;font-weight:800;letter-spacing:-0.01em;color:${C.ink}">DispatchSEO</td>` +
    `</tr></table></td></tr>` +
    // the card
    `<tr><td class="e-card" bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.line};border-radius:20px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
    `<tr><td class="e-pad" style="padding:20px 40px 0" align="center">` +
    `<img src="${esc(asset(v.base, v.hero.src))}" width="520" height="208" alt="${esc(v.hero.alt)}" style="display:block;width:100%;max-width:520px;height:auto;border:0;image-rendering:pixelated;font-family:${FONT};font-size:14px;color:${C.mute}">` +
    `</td></tr>` +
    v.rows +
    `</table></td></tr>` +
    // the note under the card
    `<tr><td class="e-mute" align="center" style="padding:20px 24px 0;font-family:${FONT};font-size:13px;line-height:1.6;color:${C.mute}">${v.note}</td></tr>` +
    // Who sent it, and how to reach us (anti-spam laws ask for both); the
    // optional emails add their stop link (email-stop.ts).
    `<tr><td class="e-mute" align="center" style="padding:8px 24px 0;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.mute}">` +
    `${esc(SENDER)} &middot; <a class="e-link" href="mailto:${SUPPORT}" style="color:${C.mute};text-decoration:underline">${SUPPORT}</a>` +
    (v.stopUrl ? ` &middot; <a class="e-link" href="${esc(v.stopUrl)}" target="_blank" style="color:${C.mute};text-decoration:underline">Stop these updates</a>` : "") +
    `</td></tr>` +
    `</table></td></tr></table></body></html>`
  );
}

// ---- the short format ---------------------------------------------------------
// Every owner email reads from the phone notification alone (owner,
// 2026-12-09): an emoji subject that says what happened, a preheader that
// says the one next thing, and a body of headline + one line + the article +
// one button. No step strips, no fact lists.

/** Headline (with its emoji) and the one line under it. */
function headline(h1: string, lead: string): string {
  return (
    `<tr><td class="e-pad" style="padding:28px 40px 0;font-family:${FONT}">` +
    `<h1 class="e-ink e-h1" style="margin:0;font-size:30px;line-height:1.15;font-weight:800;letter-spacing:-0.02em;color:${C.ink}">${h1}</h1>` +
    `<p class="e-body" style="margin:10px 0 0;font-size:17px;line-height:1.5;color:${C.body}">${lead}</p>` +
    `</td></tr>`
  );
}

function block(html: string, top = 20): string {
  return `<tr><td class="e-pad" style="padding:${top}px 40px 0">${html}</td></tr>`;
}

/** The gap between the button and the dispatcher's line. */
const GAP = `<tr><td style="padding:12px 0 0;font-size:0;line-height:0">&nbsp;</td></tr>`;

/** An article as a card you can click: optional cover, title, address. */
function articleCard(title: string, url: string, coverUrl?: string | null, pill?: string): string {
  const shown = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const cover = coverUrl
    ? `<tr><td style="padding:0;font-size:0;line-height:0">` +
      `<a href="${esc(url)}" target="_blank" style="text-decoration:none"><img src="${esc(coverUrl)}" width="518" alt="${esc(title)}" style="display:block;width:100%;max-width:518px;height:auto;border:0;border-radius:13px 13px 0 0;font-family:${FONT};font-size:14px;color:${C.mute}"></a>` +
      `</td></tr>`
    : "";
  return (
    `<table role="presentation" class="e-sub" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${C.line};border-radius:14px;background:#faf9fd">` +
    cover +
    `<tr><td style="padding:16px 20px 18px;font-family:${FONT}">` +
    (pill
      ? `<span class="e-pill" style="display:inline-block;margin:0 0 8px;padding:3px 10px;border-radius:999px;background:#e7f8f0;color:#047857;font-size:12.5px;font-weight:700;line-height:1.4">${esc(pill)}</span>`
      : "") +
    `<a class="e-ink" href="${esc(url)}" target="_blank" style="display:block;font-size:18px;line-height:1.3;font-weight:700;letter-spacing:-0.01em;color:${C.ink};text-decoration:none">${esc(title)}</a>` +
    `<p class="e-mute" style="margin:6px 0 0;font-size:13px;line-height:1.4;color:${C.mute};word-break:break-all">${esc(shown)}</p>` +
    `</td></tr></table>`
  );
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** A number with its label, for a row of up to three. One row even on a
 *  phone: three short numbers fit, and a stack of tiles pushed the articles
 *  below the fold. */
function tile(n: number, label: string, width = "33%"): string {
  return (
    `<td valign="top" width="${width}" style="padding:0 4px;font-family:${FONT}">` +
    `<table role="presentation" class="e-sub" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${C.line};border-radius:14px;background:#faf9fd"><tr>` +
    `<td style="padding:12px 12px">` +
    `<p class="e-ink" style="margin:0;font-size:24px;line-height:1.1;font-weight:800;letter-spacing:-0.02em;color:${C.ink}">${n.toLocaleString("en-US")}</p>` +
    `<p class="e-mute" style="margin:4px 0 0;font-size:13px;line-height:1.35;color:${C.mute}">${label}</p>` +
    `</td></tr></table></td>`
  );
}

function tileRow(tiles: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${tiles}</tr></table>`;
}

const bold = (s: string) => `<strong class="e-ink" style="color:${C.ink}">${esc(s)}</strong>`;

/** Subject + preheader + plain-text body, kept beside the HTML so the three
 *  can't drift apart. Senders pass these straight to Resend. */
export type EmailParts = { subject: string; text: string; html: string; headers?: Record<string, string> };

/** One-click unsubscribe headers (RFC 8058) for the optional emails, so
 *  Gmail and Apple Mail can show their own "Unsubscribe" button. */
function stopHeaders(stopUrl: string | null | undefined): Record<string, string> | undefined {
  return stopUrl ? { "List-Unsubscribe": `<${stopUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined;
}

/** The plain-text twin of the footer. */
function textFooter(stopUrl?: string | null): string {
  return `\n\n--\n${SENDER} · ${SUPPORT}` + (stopUrl ? `\nStop these updates: ${stopUrl}` : "");
}

// ---- "Your first article is live" -------------------------------------------

export type FirstArticleEmail = {
  /** Where the email's images load from: the app's public URL. */
  base: string;
  /** The site as the owner knows it, folder included for folder sites. */
  domain: string;
  title: string;
  url: string;
  dashboard: string;
  /** The article's cover, absolute; null shows the article card without it. */
  coverUrl: string | null;
};

export function firstArticleEmail(v: FirstArticleEmail): EmailParts {
  const subject = `🎉 Your first article is live on ${v.domain}`;
  const rows =
    headline("Your first article is live 🎉", `It's up on ${bold(v.domain)} right now. Google usually finds new pages within a few weeks.`) +
    block(articleCard(v.title, v.url, v.coverUrl), 22) +
    block(button(v.url, "Read it")) +
    GAP +
    signoff(v.base, "First one filed. More on the way!", { href: v.dashboard, label: "Open your dashboard" });
  return {
    subject,
    text: `Your first article is live on ${v.domain} 🎉\n\n${v.title}\n${v.url}\n\nGoogle usually finds new pages within a few weeks.\n\nYour dashboard: ${v.dashboard}` + textFooter(),
    html: shell({
      base: v.base,
      title: subject,
      preheader: `"${v.title}" is up. Tap to read it.`,
      hero: { src: EMAIL_ART.live, alt: "The DispatchSEO dispatcher waving from his desk" },
      rows,
      note: `You get this email once, for your first article.`,
    }),
  };
}

/** Kept for callers that only want the HTML (the dev preview). */
export function firstArticleHtml(v: FirstArticleEmail): string {
  return firstArticleEmail(v).html;
}

// ---- "Ready for your review" (paid sites on review) -------------------------

export type ReviewReadyEmail = {
  base: string;
  domain: string;
  title: string;
  /** /review/<id>: opens the article in the dashboard. */
  link: string;
  settings: string;
  /** The site's first article. */
  first: boolean;
};

export function reviewReadyEmail(v: ReviewReadyEmail): EmailParts {
  const subject = v.first ? `👀 Your first article for ${v.domain} is ready` : `👀 New article for ${v.domain} is ready`;
  const rows =
    headline(v.first ? "Your first article is ready 👀" : "Ready for your review 👀", `Nothing goes live on ${bold(v.domain)} until you hit Publish.`) +
    block(articleCard(v.title, v.link, null, "Waiting for you"), 22) +
    block(button(v.link, "Review and publish", "green")) +
    GAP +
    signoff(v.base, "Written and waiting. You say go.", { href: v.link, label: "Open the article" });
  return {
    subject,
    text: `${v.first ? "Your first article" : "A new article"} for ${v.domain} is ready 👀\n\n${v.title}\nReview and publish: ${v.link}\n\nNothing goes live until you hit Publish.` + textFooter(),
    html: shell({
      base: v.base,
      title: subject,
      preheader: `"${v.title}". Read it, then hit Publish.`,
      hero: { src: EMAIL_ART.live, alt: "The DispatchSEO dispatcher waving from his desk" },
      rows,
      note: `Rather have articles go out on their own? Switch to automatic publishing in <a class="e-link" href="${esc(v.settings)}" target="_blank" style="color:${C.mute};text-decoration:underline">Settings</a>.`,
    }),
  };
}

// ---- "New articles pause on <date>" (free plan, 55 days unseen) -------------

export type PauseWarningEmail = {
  base: string;
  domain: string;
  /** "December 3" */
  pauseOn: string;
  loginUrl: string;
};

export function pauseWarningEmail(v: PauseWarningEmail): EmailParts {
  const subject = `😴 New articles for ${v.domain} pause on ${v.pauseOn}`;
  const rows =
    headline(`Articles pause on ${esc(v.pauseOn)} 😴`, `We haven't seen you in almost two months. Sign in once and I keep writing for ${bold(v.domain)}.`) +
    block(button(v.loginUrl, "Sign in"), 24) +
    block(`<p class="e-mute" style="margin:0;font-family:${FONT};font-size:14px;line-height:1.5;color:${C.mute};text-align:center">The articles already on your site stay up either way.</p>`, 14) +
    GAP +
    signoff(v.base, "One sign-in and I'm back at it.", { href: v.loginUrl, label: "Sign in" });
  return {
    subject,
    text: `New articles for ${v.domain} pause on ${v.pauseOn} 😴\n\nSign in once before then and they keep coming:\n${v.loginUrl}\n\nThe articles already on your site stay up either way.` + textFooter(),
    html: shell({
      base: v.base,
      title: subject,
      preheader: `Sign in once before then and they keep coming.`,
      hero: { src: EMAIL_ART.asleep, alt: "The DispatchSEO dispatcher dozing at his desk" },
      rows,
      note: `Sent because ${esc(v.domain)} is on the free plan and its dashboard has been quiet.`,
    }),
  };
}

export function pauseWarningHtml(v: PauseWarningEmail): string {
  return pauseWarningEmail(v).html;
}

// ---- "Google is showing your article" (once per site) ------------------------

export type FirstImpressionsEmail = {
  base: string;
  domain: string;
  title: string;
  url: string;
  /** How many times Google has shown it so far. */
  impressions: number;
  dashboard: string;
  stopUrl?: string | null;
};

export function firstImpressionsEmail(v: FirstImpressionsEmail): EmailParts {
  // Impressions are times Google SHOWED it, not times anyone looked: say
  // "shown", never "seen" or "views".
  const seen = plural(v.impressions, "time", "times");
  const subject = `🔎 Google is showing your article on ${v.domain}`;
  const rows =
    headline("Google found your article 🔎", `Google has shown it in search ${bold(seen)} so far. Clicks come next.`) +
    block(articleCard(v.title, v.url), 22) +
    block(button(v.dashboard, "See it in your dashboard")) +
    GAP +
    signoff(v.base, "The long wait is over. I'll keep them coming.", { href: v.dashboard, label: "Open your dashboard" });
  return {
    subject,
    text: `Google is showing your article 🔎\n\n${v.title}\n${v.url}\n\nShown in search ${seen} so far. Clicks come next.\n\nYour dashboard: ${v.dashboard}` + textFooter(v.stopUrl),
    headers: stopHeaders(v.stopUrl),
    html: shell({
      base: v.base,
      title: subject,
      preheader: `Shown in search ${seen} so far. Clicks come next.`,
      hero: { src: EMAIL_ART.live, alt: "The DispatchSEO dispatcher waving from his desk" },
      rows,
      note: `You get this email once, the first time Google shows an article on ${esc(v.domain)}.`,
      stopUrl: v.stopUrl,
    }),
  };
}

export function firstImpressionsHtml(v: FirstImpressionsEmail): string {
  return firstImpressionsEmail(v).html;
}

// ---- "100 clicks from Google" (once per milestone, milestones.ts) -----------

export type MilestoneEmail = {
  base: string;
  domain: string;
  kind: "clicks" | "impressions";
  /** The rung just passed: 1, 10, 100... clicks; 1,000, 10,000... impressions. */
  threshold: number;
  /** What the site's articles have had from Google so far, all of them. */
  clicks: number;
  impressions: number;
  /** The article with the most of `kind`. */
  title: string;
  url: string;
  dashboard: string;
  stopUrl?: string | null;
};

export function milestoneEmail(v: MilestoneEmail): EmailParts {
  const n = v.threshold.toLocaleString("en-US");
  const firstClick = v.kind === "clicks" && v.threshold === 1;

  // Same wording rule as above: impressions are times Google SHOWED an
  // article. And nothing here promises what comes next.
  const copy = firstClick
    ? {
        subject: `🎉 Your first click from Google on ${v.domain}`,
        h1: "Your first click from Google 🎉",
        lead: `Someone searched Google, found this article and clicked through to ${bold(v.domain)}.`,
        leadText: `Someone searched Google, found this article and clicked through to ${v.domain}.`,
        pill: "First click",
        preheader: `Someone found "${v.title}" on Google and clicked.`,
        quote: "First visitor through the door!",
        note: `You get this email once, for the first click from Google on ${esc(v.domain)}.`,
      }
    : v.kind === "clicks"
      ? {
          subject: `🎉 ${n} clicks from Google on ${v.domain}`,
          h1: `${n} clicks from Google 🎉`,
          lead: `People have clicked through from Google to your articles on ${bold(v.domain)} ${bold(`${n} times`)}.`,
          leadText: `People have clicked through from Google to your articles on ${v.domain} ${n} times.`,
          pill: "Most clicked",
          preheader: `The most clicked one is "${v.title}".`,
          quote: `${n} clicks on the board. Back to my desk!`,
          note: `You get this email once, when your articles pass ${n} clicks from Google.`,
        }
      : {
          subject: `🔎 Your articles on ${v.domain}: shown on Google ${n} times`,
          h1: `Shown on Google ${n} times 🔎`,
          lead: `Google has shown your articles on ${bold(v.domain)} in search ${bold(`${n} times`)}.`,
          leadText: `Google has shown your articles on ${v.domain} in search ${n} times.`,
          pill: "Shown most",
          preheader: `The one it shows most is "${v.title}".`,
          quote: "That's a lot of search results. I'll keep writing.",
          note: `You get this email once, when Google has shown your articles ${n} times.`,
        };

  // Both totals, the milestone's own first. Two tiles sit at half width.
  const clicksTile = v.clicks > 0 ? tile(v.clicks, v.clicks === 1 ? "click from Google" : "clicks from Google", "50%") : "";
  const shownTile = v.impressions > 0 ? tile(v.impressions, v.impressions === 1 ? "time shown on Google" : "times shown on Google", "50%") : "";
  const tiles = v.kind === "clicks" ? clicksTile + shownTile : shownTile + clicksTile;
  const totalsText =
    [v.clicks > 0 ? plural(v.clicks, "click from Google", "clicks from Google") : "", v.impressions > 0 ? `shown on Google ${plural(v.impressions, "time", "times")}` : ""]
      .filter(Boolean)
      .join(", ");

  const rows =
    headline(esc(copy.h1), copy.lead) +
    (tiles ? block(tileRow(tiles), 22) : "") +
    block(articleCard(v.title, v.url, null, copy.pill), tiles ? 12 : 22) +
    block(button(v.dashboard, "See it in your dashboard")) +
    GAP +
    signoff(v.base, copy.quote, { href: v.dashboard, label: "Open your dashboard" });

  return {
    subject: copy.subject,
    text:
      `${copy.h1}\n\n${copy.leadText}\n\n${copy.pill}: ${v.title}\n${v.url}\n\n` +
      (totalsText ? `So far: ${totalsText}.\n\n` : "") +
      `Your dashboard: ${v.dashboard}` +
      textFooter(v.stopUrl),
    headers: stopHeaders(v.stopUrl),
    html: shell({
      base: v.base,
      title: copy.subject,
      preheader: copy.preheader,
      hero: { src: EMAIL_ART.live, alt: "The DispatchSEO dispatcher waving from his desk" },
      rows,
      note: copy.note,
      stopUrl: v.stopUrl,
    }),
  };
}

export function milestoneHtml(v: MilestoneEmail): string {
  return milestoneEmail(v).html;
}

// ---- "Your <month>" (monthly, only with something to show) -----------------

export type MonthlySummaryEmail = {
  base: string;
  domain: string;
  /** "November" */
  month: string;
  /** The month's new articles, newest first (the sender caps the list). */
  articles: Array<{ title: string; url: string }>;
  /** How many were published in the month, which can exceed the list. */
  published: number;
  /** The site's Search Console totals for the month; null = no data. */
  google: { impressions: number; clicks: number } | null;
  dashboard: string;
  stopUrl?: string | null;
};

export function monthlySummaryEmail(v: MonthlySummaryEmail): EmailParts {
  const g = v.google;
  const tiles =
    (v.published > 0 ? tile(v.published, v.published === 1 ? "new article" : "new articles") : "") +
    (g ? tile(g.impressions, g.impressions === 1 ? "time shown on Google" : "times shown on Google") : "") +
    (g && g.clicks > 0 ? tile(g.clicks, g.clicks === 1 ? "click from Google" : "clicks from Google") : "");

  const shown = v.articles.slice(0, 3);
  const list = shown.map((a) => `<tr><td style="padding:0 0 10px">${articleCard(a.title, a.url)}</td></tr>`).join("");
  const more = v.published - shown.length;

  const subject =
    v.published > 0
      ? `📈 Your ${v.month}: ${plural(v.published, "new article", "new articles")} on ${v.domain}`
      : `📈 Your ${v.month} on ${v.domain}: shown on Google ${plural(g?.impressions ?? 0, "time", "times")}`;
  const googleLine = g ? `Shown on Google ${plural(g.impressions, "time", "times")}` + (g.clicks > 0 ? `, ${plural(g.clicks, "click", "clicks")}` : "") : "";

  const rows =
    headline(`Your ${esc(v.month)} 📈`, `Here's how ${bold(v.domain)} did.`) +
    block(tileRow(tiles), 22) +
    (list
      ? block(
          `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${list}</table>` +
            (more > 0 ? `<p class="e-mute" style="margin:2px 0 0;font-family:${FONT};font-size:14px;color:${C.mute}">+ ${esc(plural(more, "more", "more"))} in your dashboard</p>` : ""),
          22,
        )
      : "") +
    block(button(v.dashboard, "Open your dashboard")) +
    GAP +
    signoff(v.base, `${v.month} filed. On to the next one!`, { href: v.dashboard, label: "Open your dashboard" });

  return {
    subject,
    text:
      `Your ${v.month} on ${v.domain} 📈\n\n` +
      (v.published > 0 ? `${plural(v.published, "new article", "new articles")}:\n` + shown.map((a) => `- ${a.title}\n  ${a.url}`).join("\n") + "\n\n" : "") +
      (googleLine ? `${googleLine}.\n\n` : "") +
      `Your dashboard: ${v.dashboard}` +
      textFooter(v.stopUrl),
    headers: stopHeaders(v.stopUrl),
    html: shell({
      base: v.base,
      title: subject,
      preheader: googleLine ? `${googleLine}. Here's your recap.` : `Here's your recap for ${v.domain}.`,
      hero: { src: EMAIL_ART.live, alt: "The DispatchSEO dispatcher waving from his desk" },
      rows,
      note: `Once a month, only when there's something to show.`,
      stopUrl: v.stopUrl,
    }),
  };
}

export function monthlySummaryHtml(v: MonthlySummaryEmail): string {
  return monthlySummaryEmail(v).html;
}
