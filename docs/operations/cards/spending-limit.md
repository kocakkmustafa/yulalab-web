# Card: spending limit

For everything of ours that runs as a Worker on Cloudflare. A spending limit of the account holds for all Workers together, not for the site alone.

## You see

Pages open and look well. Every form fails, the confirmation link in our mails opens an error page, no mail leaves, and the timers write no line at all. An address
that needs the Worker answers with the number `1103`. Or a mail of Cloudflare says that a spending limit is reached.

The mail of Cloudflare comes only if an address was entered for the limit; no mail proves nothing.

**1103 almost always means the limit, not the site; the panel decides (First look). Do not go back a version, do not deploy, do not change a secret:** the same code runs again as soon as the limit allows it.

## First look

```
H=https://yulalab.com
curl -sS -o /dev/null -w '%{http_code}\n' $H/accessibility
curl -sS -i $H/api/health
```

The first is a ready file and needs no Worker, the second needs it. Cloudflare does not say which status comes with 1103, so read the body, not only the first line.

| `/accessibility` | `/api/health` | Meaning |
|---|---|---|
| 200 | `1103` in the body | this card. Now look into the panel: Billing > Spend Management, the row Workers |
| 200 | 200 with `"ok":true` | the Worker runs. Forms fail all the same: card [Database away](database-away.md) |
| 200 | another error number | card [Site down](site-down.md) |
| no page | anything | card [Site down](site-down.md) |

The row Workers says that the limit is reached: go to Do. It does not say so: 1103 can have other causes, see "Stop when".

What stands still, and what does not:

| Stands still | Goes on |
|---|---|
| all forms, the robot check, the two pages opened from a mail (`/data-request/verify`, `/motion/consent`) | every page, picture and document that is a ready file |
| `/api/health`, `/api/health/jobs` | `/version.json` (so it proves nothing here), the redirects that are rules of the host |
| the mail timer and the daily deletion: a blocked timer is not started, so it cannot report anything | mails that wait: they stay in the database |
| `/links`, `/studio`, `/press`, unknown addresses, other spellings of an address | the backup job, once its timer is on: it runs at GitHub and asks the database itself |

Whoever sends a form reads that the outcome is not known, keeps the text and sees our mail address. Nothing of it was stored.

## Do

1. Write down the time (UTC) and what the row Workers shows: the limit, what was spent, the day the period ends.
2. **What used it up?** Panel, Workers & Pages, each Worker > Metrics: which one has far more requests or processor time than usual, and since when?
   - a load run or a measurement of our own: stop it first.
   - one address or one kind of request, far more than people make: Security > Analytics of the domain, grouped by path and by address (Events shows only
     what was already stopped). First compare it with our own monitors and scripts: ours is switched off, not shut out. A stranger's: the founder decides about a
     rule (Security > Security rules, Create rule, that address or path, Block) **before** the limit is raised, or the new amount is used up in the same way.
   - our own code that asks again and again since a deploy: that is a fault of its own, card [Wrong deploy](wrong-deploy.md), after step 3.
   - nothing stands out: more people than the limit was made for.
3. **The founder decides:** raise the limit, or wait until the period ends and the block goes by itself. Say what each means: waiting costs nothing and
   keeps the forms closed until that day; raising costs at most about the added amount, a little more is possible because the block comes late.
4. Raise it: panel, Billing > Spend Management > row Workers > Edit the spending limit. The new amount must be above what was already spent. It can take a few
   minutes. Do not switch the limit off instead.
5. Repeat the first look every minute, for at most fifteen minutes.

## Stop when

- the row Workers does not say that the limit is reached: raise nothing. Look at `https://www.cloudflarestatus.com`, then the founder asks the support of Cloudflare.
- the limit was raised, fifteen minutes have passed and 1103 is still there: do not raise it a second time. The founder asks the support.
- the new amount is being used up as fast as the first: stop raising. The cause of step 2 is not found.

## Done when

- `/api/health` answers 200 twice, five minutes apart.
- With the health secret `/api/health/jobs` shows `waiting` as `null` or falling: the mail timer comes every 5 minutes and sends what waited (card [Mail stuck](mail-stuck.md), First look).
- The daily deletion ran again by itself at its next time, if it is open (card [Purge stopped](purge-stopped.md)).
- People whose link for a data request ended during the block (it lives 24 hours) send the form again; who wrote to our address gets an answer by hand.
- Written down in the note of the incident: from when to when, what used the amount up, the old and the new limit. The figures never go into this repository.

## Only the founder

Raising a limit is money: the amount, the click and the login to the billing page. A rule that shuts out visitors.
