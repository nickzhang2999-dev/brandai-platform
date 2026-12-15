"""Verify exact approved branch coverage and retain product image acceptance gates."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
APPROVED = {
    'main', 'df-2-sol', 'devUpdate1012', 'claude/novart-product-integration', 'claude/layer-quality',
    'fix/p1-remove-captured-bundle', 'fix/p2-security',
    'fix/p3-ai-reliability', 'fix/p4-frontend', 'chore/p5-engineering',
}


class ProductWorkflowTests(unittest.TestCase):
    def test_clarification_fixture_is_separate_from_unconfigured_generation_api(self):
        source = (ROOT / '.github/workflows/novart-integration.yml').read_text(encoding='utf-8')
        self.assertIn('WORKBENCH_TEST_URL="$WORKBENCH_API_URL" pnpm -F web exec tsx scripts/verify-workbench-backend.ts', source)
        self.assertIn('test "$WORKBENCH_API_URL" != "', source)
        for name, port in (('Real login, owned canvas, database and durable upload acceptance', 3002),
                           ('Check the built containers against the disposable database', 3102)):
            step = source.split('      - name: ' + name + '\n', 1)[1].split('      - name:', 1)[0]
            api = f'next start -H 127.0.0.1 -p {port} &'
            self.assertIn(f'WORKBENCH_API_URL=http://127.0.0.1:{port}', step)
            self.assertEqual(step.count('IMAGE_PROVIDER_API_KEY='), 1)
            self.assertLess(step.index(api), step.index('export IMAGE_PROVIDER='))
            self.assertIn('IMAGE_PROVIDER_BASE_URL=http://127.0.0.1:1/v1', step)
            self.assertIn('test "${WORKBENCH_TEST_GENERATION:-0}" = 0', step)

    def test_packaged_ai_gate_matches_web_required_capabilities(self):
        """A client capability upgrade must not leave the image gate on r1."""
        source = (ROOT / '.github/workflows/novart-integration.yml').read_text(encoding='utf-8')
        web = (ROOT / 'apps/web/src/lib/ai-service.ts').read_text(encoding='utf-8')
        for field, constant in (
            ('studioDecompositionRevision', 'REQUIRED_AI_STUDIO_DECOMPOSITION_REVISION'),
            ('studioDecompositionQueueRevision', 'REQUIRED_AI_STUDIO_DECOMPOSITION_QUEUE_REVISION'),
            ('studioLayerPlanRevision', 'REQUIRED_AI_STUDIO_LAYER_PLAN_REVISION'),
        ):
            required = re.search(r'export const ' + constant + r' = "([a-z0-9-]+)";', web)
            self.assertIsNotNone(required, constant)
            asserted = re.findall(r"assert ai_health\.get\('" + field + r"'\) == '([a-z0-9-]+)'", source)
            self.assertEqual(asserted, [required[1]], field)

    def test_sol_visual_adapter_and_packaged_ai_have_matching_receipt_capabilities(self):
        source = (ROOT / '.github/workflows/novart-integration.yml').read_text(encoding='utf-8')
        web = (ROOT / 'apps/web/src/lib/ai-service.ts').read_text(encoding='utf-8')
        adapter = source.split('      - name: Compare both archived edits', 1)[1].split('      - name:', 1)[0]
        start = adapter.index(' -m uvicorn ')
        self.assertIn('--target receipts -f deploy/novart/Dockerfile.ai', adapter[:start])
        self.assertIn('export DEEPFLARE_NATIVE_IMAGE_RECEIPTS=', adapter[:start])
        for field in ('studioImageReceiptRevision', 'solVisualReceiptRevision'):
            expected = re.search(r'body\.' + field + r' === "([a-z0-9-]+)"', web)
            self.assertIsNotNone(expected, field)
            self.assertIn(f"assert health.get('{field}') == '{expected[1]}'", adapter[start:])
            self.assertIn(f"assert ai_health.get('{field}') == '{expected[1]}'", source)

    def test_isolated_sol_tests_run_before_image_publication_and_reject_skips(self):
        source = (ROOT / '.github/workflows/novart-integration.yml').read_text(encoding='utf-8')
        before_publish = source.split('      - name: Publish checked Garage storage image', 1)[0]
        steps = {step.splitlines()[0]: step for step in before_publish.split('      - name: ')[1:]}
        browser = steps['Verify Sol canvas interactions in Chromium']
        protocol = steps['Verify Sol canvas, visual recovery and budgets in the DSH image']
        for step, suites in (
            (browser, ('object-panel-browser', 'design-canvas-browser')),
            (protocol, ('object-postgres', 'visual-recovery-postgres', 'delivery-budget-postgres')),
        ):
            self.assertIn("if: github.ref == 'refs/heads/df-2-sol'", step)
            self.assertIn('r.numPassedTests !== r.numTotalTests', step)
            for suite in suites:
                self.assertIn(f'tests/sol-{suite}.test.ts', step)
        self.assertIn('export TEST_CHROME', browser)
        self.assertIn('createdb -U integration sol_protocol_fixture', protocol)
        self.assertIn('prisma migrate deploy', protocol)
        self.assertIn('--workdir /app/apps/web', protocol)
        self.assertIn('-e SOL_OBJECT_TEST_DB', protocol)
        self.assertNotIn('SOL_AGENT_TEST_DB', protocol)
        self.assertIn('test -x "$SOL_DSH_EXECUTABLE"', protocol)
        self.assertIn('node node_modules/vitest/vitest.mjs run', protocol)

    def test_push_and_both_dispatch_guards_allow_exactly_approved_branches(self):
        wrapper = (ROOT / '.github/workflows/branch-image.yml').read_text(encoding='utf-8')
        product = (ROOT / '.github/workflows/novart-integration.yml').read_text(encoding='utf-8')
        values = re.search(r'^    branches: \[([^\]]+)\]$', wrapper, re.MULTILINE)
        self.assertIsNotNone(values)
        self.assertEqual({v.strip().strip("'\"") for v in values[1].split(',')}, APPROVED)
        for source in (wrapper, product):
            guards = re.findall(r'^    if: (.+)$', source, re.MULTILINE)
            self.assertEqual(len(guards), 1)
            predicates = guards[0].split(' || ')
            self.assertEqual(set(predicates), {"github.ref == 'refs/heads/" + name + "'" for name in APPROVED})
            self.assertEqual(len(predicates), len(APPROVED))
            self.assertNotIn('previews/novart-workbench', source)

    def test_only_verified_product_images_are_published(self):
        source = (ROOT / '.github/workflows/novart-integration.yml').read_text(encoding='utf-8')
        steps = re.findall(r'^      - name: (.+)$', source, re.MULTILINE)
        publish = steps.index('Publish checked images')
        for gate in (
            'Owned React editor interaction regression with isolated fixtures',
            'Repository gates',
            'Real login, owned canvas, database and durable upload acceptance',
            'Validate Garage storage image and durable permissions',
            'Check the built containers against the disposable database',
        ):
            self.assertLess(steps.index(gate), publish)
        self.assertNotRegex(source, r'continue-on-error:\s*true')
        for command in ('pnpm test', 'pnpm test:ai', 'pnpm -F web typecheck', 'pnpm -F web build'):
            self.assertRegex(source, r'(?m)^          ' + re.escape(command) + r'$')


if __name__ == '__main__':
    unittest.main(verbosity=2)
