# Anonymous speed measurement (YL-103)

How fast the site is for real visitors: loading (LCP), reaction (INP) and layout stability (CLS), as a 75th
percentile per device kind, always next to the sample size. **Built and switched off.** Proven by
`tests/field-speed.test.ts` (browser script, server, report) and `tests/field-speed-db.test.ts` (real PostgreSQL).

## Switch

`NEXT_PUBLIC_FIELD_SPEED_ENABLED`, on only with exactly `1`. The pages are ready-made files, so the script needs a new
build. A build without the variable leaves the route reading it at run time: set only there, the route would open but
no page would send. Off:
the inline script in the page head is byte for byte the old one, no request is made, and `POST /api/field-speed`
answers 404. A build that does not know its commit sends nothing even when on.

Before switching on, in this order:
1. the table below exists (migration);
2. the purge covers it (below), is itself switched on (`YULA_PURGE_ENABLED`, off by default) and one real run was seen;
3. the privacy text is published in all languages (YL-073), and it is decided whether consent is needed;
4. the variable is added to `env` in `next.config.mjs` (`=== "1" ? "1" : "0"`, like the W8 flag, so that it is fixed at
   build) and to `productionBuildEnv` in `scripts/cloudflare-profile.mjs`, which drops every name it does not list;
5. only then the switch, with a new build; check once in the browser's tools that Back is still instant (the message is
   sent while the page is being left).

## What is sent

One message per page load, when the page is first hidden or left. Every value is from a fixed list:

| Field | Values |
|---|---|
| `v` | 1 |
| `release` | commit of the build; the server takes only the version it runs itself |
| `device` | `phone`, `tablet`, `desktop`; from touch or mouse and one screen limit (600), the size itself is not sent |
| `page` | `home`, `products`, `product`, `lab`, `notes`, `note`, `about` |
| `lcp` | milliseconds, rounded up to 100, at most 10000 |
| `inp` | milliseconds, rounded up to 10, at most 2000 |
| `cls` | hundredths, rounded up, at most 100 |

Never sent as a field: address, parameters, product or note name, language, time, id, user agent. The request carries
no cookie, and as referrer only the site's own origin. The browser stores nothing. Like every request it shows the
server the IP address, user agent and language headers; our code uses the IP only for the limit of 30 per minute, in
memory and hashed with a key that lives as long as the process, and reads the others not at all. What the host's own
request log keeps is a hosting setting (`error-reports.md`).

Nothing is sent when:
- the browser asks for it: Global Privacy Control or Do Not Track. The server also drops such a request;
- the page is not in the list above. Left out on purpose: contact, consulting, studio, start, data request, consent,
  deletion, privacy, terms, support. A new page is unmeasured until someone adds it;
- the visitor moved from a measured page to one of those without a new page load and leaves from there;
- the page was opened in the background or prerendered.

The server refuses every unknown field and every value outside the lists, also a number finer than the step.

## What is stored

Counters, not visits: week, version, device, page kind, metric, value step, number. With very few visitors a counter
can stand for one page load, and its three values can be recognised as belonging together; they still name nobody.

Answers: 202 counted, 204 browser signal, 400/408/413 not the agreed message, 403 other site, 404 off, 429 too many,
503 no storage. Until the table exists the answer is 503 and no value is kept; the log gets the fixed error line.

## Report

`pnpm exec tsx scripts/ops/field-speed-report.ts [--page product] [--release <40-hex>]`, reads only. It covers the four
full weeks before this one and the running week. Below 100 page loads for a device kind and metric it prints
`too few` with the sample size and no value.

    LCP phone    p75 <= 2300 ms  (n = 412)
    LCP tablet   too few  (n = 9, needs 100)

Usual limits for "good": LCP 2500 ms, INP 200 ms, CLS 0.10.

## Limits of the numbers

- Anyone can send made-up values that fit the lists; the limit per address only slows that down. The numbers are a
  hint for our own work, not proof for a public claim.
- Browsers without these interfaces are missing; one that supports only some sends only those.
- A visitor who comes back to a hidden tab is not measured again. INP and CLS end when the page changes inside the
  site; a click that itself changes the page may be missing.
- Visitors with GPC or DNT are missing by design.
- CLS is sent only with an LCP, so a page left while still empty does not count as stable.
- An unknown address below `/projects/` or `/notes/` shows the not-found page and counts as `product` or `note`.
- A visitor who changes the page and comes back without any measurable event in between is counted on.

## Request to the migration writer

Next free number after YL-065b and YL-061g. The block needs the settings `yulalab.intake_role`, `yulalab.mail_role`
and `yulalab.purge_role` of 0009, and the usual preflight and ledger of the runner around it.
`tests/field-speed-db.test.ts` runs exactly this text; when the migration exists, let the test read the file and
remove the block here.

```sql
CREATE TABLE field_speed_counts (
    week date NOT NULL,
    release text NOT NULL,
    device text NOT NULL,
    page text NOT NULL,
    metric text NOT NULL,
    value integer NOT NULL,
    hits bigint NOT NULL,
    PRIMARY KEY (week, release, device, page, metric, value),
    CONSTRAINT field_speed_week_is_monday CHECK (extract(isodow FROM week) = 1),
    CONSTRAINT field_speed_release_is_a_commit CHECK (release ~ '^[0-9a-f]{40}$'),
    CONSTRAINT field_speed_device_is_coarse CHECK (device IN ('phone', 'tablet', 'desktop')),
    CONSTRAINT field_speed_page_is_a_kind CHECK (page IN ('home', 'products', 'product', 'lab', 'notes', 'note', 'about')),
    CONSTRAINT field_speed_value_is_a_step CHECK (
        (metric = 'cls' AND value BETWEEN 0 AND 100)
        OR (metric = 'inp' AND value BETWEEN 0 AND 2000 AND value % 10 = 0)
        OR (metric = 'lcp' AND value BETWEEN 0 AND 10000 AND value % 100 = 0)
    ),
    CONSTRAINT field_speed_hits_positive CHECK (hits > 0)
);
REVOKE ALL ON TABLE field_speed_counts FROM PUBLIC;
ALTER TABLE field_speed_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_speed_counts FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
    intake_role text := current_setting('yulalab.intake_role');
    mail_role text := current_setting('yulalab.mail_role');
    purge_role text := current_setting('yulalab.purge_role');
    api_role text;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF to_regrole(api_role) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE field_speed_counts FROM %I', api_role);
        END IF;
    END LOOP;
    EXECUTE format('REVOKE ALL ON TABLE field_speed_counts FROM %I, %I, %I', intake_role, mail_role, purge_role);
    -- The site counts up and the report reads: no DELETE, and only the number can change.
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (hits) ON TABLE field_speed_counts TO %I', intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_select ON field_speed_counts FOR SELECT TO %I USING (true)', intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_insert ON field_speed_counts FOR INSERT TO %I WITH CHECK (true)', intake_role);
    EXECUTE format('CREATE POLICY yulalab_intake_update ON field_speed_counts FOR UPDATE TO %I USING (true) WITH CHECK (true)', intake_role);
    -- The purge sees and deletes only weeks that began more than 91 days ago. The mail role gets nothing.
    EXECUTE format('GRANT SELECT (week), DELETE ON TABLE field_speed_counts TO %I', purge_role);
    EXECUTE format($policy$CREATE POLICY yulalab_purge_access ON field_speed_counts FOR ALL TO %I
                    USING (week < (now() AT TIME ZONE 'UTC')::date - 91)$policy$, purge_role);
END
$$;
```

**Lifetime: 13 weeks from the start of the week, then deleted by the next purge run (92nd day at the earliest).** In the same migration `purge_expired()` gets one more target, `field_speed_counts`, with the
statement below, and `purge_due_schedule` and `purge_pending_counts` get the matching row (due from
`((week + 92)::timestamp AT TIME ZONE 'UTC')`; the view owner needs `SELECT (week)` and a policy). The clock is never ahead of the database's, in the dry run too, as 0018 does for the
request counts. The present texts are in 0010, 0017 and 0018 and belong to their writer. Only the statement was run here.

```sql
DELETE FROM field_speed_counts WHERE week < (least(as_of, now()) AT TIME ZONE 'UTC')::date - 91;
```

Also in that change: the new row in `tests/helpers/db-role-matrix.ts` (intake `SELECT INSERT UPDATE(hits)`, mail
nothing, purge `SELECT(week) DELETE`, view owner `SELECT(week)`). Way back: switch off and new build; then restore the two
views and `purge_expired()` without this target; only then `DROP TABLE field_speed_counts`, never with `CASCADE`: that
would take the purge views along and stop the deletion of personal data.
