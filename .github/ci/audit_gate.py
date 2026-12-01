"""pnpm audit kapisi siniflandirmasi (ci.yml 'Collect' adimi bunu cagirir).

Kabul edilen risk (yalniz bu; baska her sapma FAIL):

GHSA-vfj7-8cjw-p6xm (braces) - eski kabul, mantigi degistirilmedi.
GHSA-fc5q-39xc-vjpf (picomatch) kabulu WEB-062 ile kaldirildi: advisory 2026-11-18'de geri cekildi.
"""

BRACES_ID = 'GHSA-vfj7-8cjw-p6xm'
BRACES_PATH = '.>eslint-config-next>@next/eslint-plugin-next>fast-glob>micromatch>braces'

ACCEPTED_STATES = ('PASS_RAW_AUDIT', 'PASS_KNOWN_CONDITIONALLY_ACCEPTED', 'FAIL_KNOWN_CONDITIONALLY_ACCEPTED')


def classify(scope, raw, code):
    vuln = raw['metadata']['vulnerabilities']
    advisory_values = list(raw['advisories'].values())
    dangerous = [a for a in advisory_values if a['severity'] in ('high', 'critical')]
    highs = [a for a in dangerous if a['severity'] == 'high']
    expected_high = len(highs)
    valid = raw.get('muted') == [] and code in (0, 1) and int(vuln['critical']) == 0 and int(vuln['high']) == expected_high
    if not valid:
        return 'FAIL_UNKNOWN_OR_INCOMPLETE', dangerous
    if code == 0 and not dangerous:
        return 'PASS_RAW_AUDIT', dangerous
    if code == 1 and len(dangerous) == 1:
        advisory = dangerous[0]
        findings = advisory.get('findings', [])
        if scope == 'audit_full':
            exact = advisory.get('github_advisory_id') == BRACES_ID and advisory.get('module_name') == 'braces' and advisory.get('severity') == 'high' and bool(findings)
            exact = exact and all(f.get('version') == '3.0.3' and bool(f.get('paths')) and set(f['paths']) == {BRACES_PATH} for f in findings)
            if exact:
                return 'FAIL_KNOWN_CONDITIONALLY_ACCEPTED', dangerous
    return 'FAIL_OUTSIDE_ACCEPTED_RISK', dangerous
