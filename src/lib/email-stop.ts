import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "./db";
import { captureServer } from "./posthog-server";

// "Stop these updates" for the optional owner emails (good-news-email.ts:
// "Google is showing your article", the milestones and the monthly recap).
// One stop covers all of them. The account's
// service emails (first article live, ready for review, the free plan's
// pause warning) carry no stop link: they are about the account itself.
//
// The link names the owner by user id plus an HMAC of it, so nobody can stop
// another owner's emails by guessing ids. The key is EMAIL_STOP_SECRET, else
// the service-role key every deployment already has (domain-separated by the
// "email-stop:" prefix, so the signature is useless for anything else).
//
// A stop is one app_events row (good_news_emails_stopped). Opening the link
// shows a confirm button and only the POST records it, because mail scanners
// open every link in an email: a GET that unsubscribed would stop people's
// emails without them ever clicking. The same POST answers the one-click
// List-Unsubscribe header (RFC 8058) that Gmail and Apple Mail show.

const EVENT = "good_news_emails_stopped";

function key(): string | null {
  return process.env.EMAIL_STOP_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || null;
}

function sign(userId: string): string | null {
  const k = key();
  return k ? createHmac("sha256", k).update(`email-stop:${userId}`).digest("base64url") : null;
}

/** The stop link for an owner, or null when the deployment has no key. */
export function stopUrl(base: string, userId: string): string | null {
  const sig = sign(userId);
  return sig ? `${base.replace(/\/+$/, "")}/api/email/stop?u=${encodeURIComponent(userId)}&s=${sig}` : null;
}

export function validStop(userId: string, sig: string): boolean {
  const want = sign(userId);
  if (!want || !sig) return false;
  const a = Buffer.from(want);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Has this owner stopped the optional emails? Unsure counts as yes. */
export async function goodNewsStopped(userId: string): Promise<boolean> {
  const { data, error } = await db().from("app_events").select("id").eq("event", EVENT).eq("distinct_id", userId).limit(1);
  return Boolean(error) || Boolean(data?.length);
}

export async function stopGoodNews(userId: string): Promise<void> {
  if (await goodNewsStopped(userId)) return;
  await captureServer(userId, EVENT, {});
}
