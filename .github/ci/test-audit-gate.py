"""audit_gate.classify kabul/red senaryolari; ag, build ve canli istek yok."""
import importlib.util
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("audit_gate", Path(__file__).with_name("audit_gate.py"))
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


def adv(id_='GHSA-aaaa-bbbb-cccc', module='foo', severity='high', paths=('.>foo',)):
    return {'github_advisory_id': id_, 'module_name': module, 'severity': severity,
            'findings': [{'version': '1.0.0', 'paths': [p]} for p in paths]}


def braces(paths=None, version='3.0.3'):
    return {'github_advisory_id': gate.BRACES_ID, 'module_name': 'braces', 'severity': 'high',
            'findings': [{'version': version, 'paths': paths or [gate.BRACES_PATH]}]}


def audit(advisories, high, critical=0, muted=None):
    return {'metadata': {'vulnerabilities': {'high': high, 'critical': critical}},
            'advisories': {str(i): a for i, a in enumerate(advisories)}, 'muted': [] if muted is None else muted}


class AuditGate(unittest.TestCase):
    def test_clean_and_exit0_with_findings(self):
        self.assertEqual(gate.classify('audit_prod', audit([], 0), 0)[0], 'PASS_RAW_AUDIT')
        self.assertEqual(gate.classify('audit_full', audit([], 0), 0)[0], 'PASS_RAW_AUDIT')
        self.assertEqual(gate.classify('audit_prod', audit([adv()], 1), 0)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')

    def test_unknown_high_rejected(self):
        self.assertEqual(gate.classify('audit_prod', audit([adv()], 1), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')
        self.assertEqual(gate.classify('audit_full', audit([adv()], 1), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')

    def test_picomatch_acceptance_removed(self):
        # GHSA-fc5q-39xc-vjpf geri cekildi (2026-11-18); kabul kaldirildi, bu id artik bilinmeyen risktir.
        pm = adv(id_='GHSA-fc5q-39xc-vjpf', module='picomatch', paths=['.>next-intl>@parcel/watcher>picomatch'])
        self.assertEqual(gate.classify('audit_prod', audit([pm], 1), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')
        self.assertEqual(gate.classify('audit_full', audit([pm], 1), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')
        self.assertFalse(hasattr(gate, 'PICOMATCH_ID'))

    def test_extra_high_advisory_rejected(self):
        self.assertEqual(gate.classify('audit_full', audit([braces(), adv()], 2), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')

    def test_critical_rejected(self):
        self.assertEqual(gate.classify('audit_prod', audit([adv(severity='critical')], 0, critical=1), 1)[0], 'FAIL_UNKNOWN_OR_INCOMPLETE')
        self.assertEqual(gate.classify('audit_prod', audit([adv(), adv(id_='GHSA-xxxx-xxxx-xxxx', severity='critical')], 1, critical=1), 1)[0], 'FAIL_UNKNOWN_OR_INCOMPLETE')

    def test_counter_mismatch_rejected(self):
        self.assertEqual(gate.classify('audit_full', audit([adv()], 5), 1)[0], 'FAIL_UNKNOWN_OR_INCOMPLETE')

    def test_muted_and_exit_code_rejected(self):
        self.assertEqual(gate.classify('audit_prod', audit([], 0, muted=['x']), 0)[0], 'FAIL_UNKNOWN_OR_INCOMPLETE')
        self.assertEqual(gate.classify('audit_prod', audit([adv()], 1), 2)[0], 'FAIL_UNKNOWN_OR_INCOMPLETE')

    def test_braces_legacy_unchanged(self):
        self.assertEqual(gate.classify('audit_full', audit([braces()], 1), 1)[0], 'FAIL_KNOWN_CONDITIONALLY_ACCEPTED')
        self.assertEqual(gate.classify('audit_prod', audit([braces()], 1), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')
        self.assertEqual(gate.classify('audit_full', audit([braces(paths=['.>other>braces'])], 1), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')
        self.assertEqual(gate.classify('audit_full', audit([braces(version='3.0.4')], 1), 1)[0], 'FAIL_OUTSIDE_ACCEPTED_RISK')


if __name__ == '__main__':
    unittest.main()
