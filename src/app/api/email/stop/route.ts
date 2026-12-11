import { stopGoodNews, validStop } from "@/lib/email-stop";

// The "Stop these updates" link in the optional owner emails (email-stop.ts).
// GET shows a confirm button; POST records the stop. POST is also what
// Gmail/Apple Mail send for the one-click List-Unsubscribe header.
// /api/* is outside the proxy's login gate, so a signed-out owner reaches it.

export const dynamic = "force-dynamic";

const page = (body: string) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DispatchSEO emails</title>` +
      `<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f2f0f7;color:#17141f}` +
      `@media (prefers-color-scheme:dark){body{background:#0f0d15;color:#f4f2fa}}main{max-width:420px;padding:32px;text-align:center}h1{font-size:24px;margin:0 0 8px}p{margin:0 0 20px;opacity:.8}` +
      `button{font:inherit;font-weight:700;color:#fff;background:#7c3aed;border:0;border-radius:12px;padding:14px 24px;cursor:pointer}</style></head><body><main>${body}</main></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

const BAD = `<h1>This link doesn't work</h1><p>It may be cut short. Open it again from the email.</p>`;

function params(url: string): { u: string; s: string } {
  const q = new URL(url).searchParams;
  return { u: q.get("u") ?? "", s: q.get("s") ?? "" };
}

export function GET(req: Request): Response {
  const { u, s } = params(req.url);
  if (!validStop(u, s)) return page(BAD);
  return page(
    `<h1>Stop these updates?</h1><p>You won't get the emails about your articles on Google (the first time one is shown, your first click, milestones) or the monthly recap anymore. Your articles keep going out as before.</p>` +
      `<form method="post"><button type="submit">Stop them</button></form>`,
  );
}

export async function POST(req: Request): Promise<Response> {
  const { u, s } = params(req.url);
  if (!validStop(u, s)) return page(BAD);
  await stopGoodNews(u);
  return page(`<h1>Done 👍</h1><p>No more updates. Your articles keep going out as before.</p>`);
}
