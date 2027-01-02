/**
 * One switch for the reply-time sentence: the support page says when we reply, and the language notice of the contact and
 * studio pages loses its clause that promises no delivery time. The two change together, so they cannot contradict.
 *
 * Off until publication is decided. On: `true` here in a commit of its own, together with the tests that hold today's
 * words. Way back: `false` and a new build.
 */
export const REPLY_TIME_LIVE: boolean = false;
