# Card: domain or certificate

For `yulalab.com`, `www.yulalab.com` and `links.yulalab.com`. The records lie at Cloudflare after the move.

## You see

The browser warns about the certificate, says that the name was not found, or shows a page that is not ours. No page of the site is reached.

## First look

For each name `N`:

```
dig +short NS yulalab.com
dig +short N A; dig +short N AAAA; dig +short N CNAME
dig +short N A @1.1.1.1
curl -sSI https://N/ | head -5
openssl s_client -connect N:443 -servername N </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
```

| You find | Meaning | Do |
|---|---|---|
| no NS line, or `whois yulalab.com` shows an end date in the past or a hold | the domain itself | A |
| NS there, no address for N | the record is gone | B |
| an address, but not ours, or an answer without `server: cloudflare` | the record is wrong | B |
| `notAfter` in the past | the certificate ended | C |
| the list of names does not hold N | the certificate is for another name | C |
| all fine here, wrong for one person | their network or an old answer in a cache | wait for the TTL |

## Do

**A. The domain ended or is locked.** Only the founder can pay or answer the registrar. Tell the founder at once: after some weeks somebody else can buy it.
Mail to the domain fails as well, so use another way to reach people.

**B. A record.**

1. Panel > the zone `yulalab.com` > DNS > Records: copy all records before you change one. That is the way back.
2. The site: Workers & Pages > `yulalab-web` > Settings > Domains & Routes must list `yulalab.com` and `www.yulalab.com`. Missing: Add > Custom domain; Cloudflare
   writes the record and the certificate itself. A hand-made record of the same name stands in the way: remove it first.
3. `links.yulalab.com` is a CNAME to the place where the Links page lies (`<owner>.github.io`), not to the Worker: [`runbook.md`](../runbook.md), 5b.
4. Do not touch `MX` and `TXT` records: they carry our mail.

**C. The certificate.**

1. `yulalab.com`, `www`: SSL/TLS > Edge Certificates: is the state "Active"? Not: read the reason there. Most often a `CAA` record that does not allow the
   authority (`dig +short CAA yulalab.com`), or the custom domain is missing (B 2).
2. Remove the wrong `CAA` record, or remove and add the custom domain again. A new certificate can take minutes, sometimes hours.
3. `links`: in the settings of its Pages repository, remove and enter the domain again; then "Enforce HTTPS".

## Stop when

- you did not copy the records first.
- the name servers are not the ones you know: somebody may have taken over the domain. Change nothing, tell the founder at once.
- somebody proposes to switch off HTTPS or to tell people to click the warning away. Our site tells browsers for two years to use HTTPS only,
  so without a certificate it cannot be reached at all.

## Done when

- From two networks: `curl -sSI https://N/` answers without `-k` for all three names.
- `notAfter` is at least 14 days ahead, and the list of names holds N.
- `node scripts/verify-switch.mjs https://yulalab.com` ends with exit 0.
- The old and new records are written down.

## Only the founder

The registrar, its bill, the login to the Cloudflare account.
