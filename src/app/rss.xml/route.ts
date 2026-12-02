import { buildFeed, feedResponse } from "../rss/feed";

export const runtime = "nodejs";
export const dynamic = "force-static";

/** Turkish notes feed: /rss.xml. English: /rss/en.xml. */
export async function GET() {
  return feedResponse(await buildFeed("tr"));
}
