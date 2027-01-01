"""Negative and positive tests of the pull request title gate (deploy-title-gate.py). No network."""
import importlib.util
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('deploy_title_gate', Path(__file__).resolve().parent / 'deploy-title-gate.py')
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


class PrTitleGate(unittest.TestCase):
    def test_negative(self):
        for title in ('', 'feat: yeni ozellik', 'WEB-062: audit', 'chore: release notes', 'fix: skip netlify'):
            self.assertFalse(gate.check(title)[0], title)

    def test_positive(self):
        for title in ('ci: x [skip netlify]', 'ci: x [Skip Netlify]', 'release: ilk yayin', '  release: bosluklu'):
            self.assertTrue(gate.check(title)[0], title)


if __name__ == '__main__':
    unittest.main()
