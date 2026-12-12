"""Run the PR isolation job's own Bash guard without creating a pull request."""
import os
from pathlib import Path
import shutil
import subprocess
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / ".github/workflows/deepflare-v2-isolation.yml").read_text(encoding="utf-8")
GUARD = textwrap.dedent(SOURCE.split("        run: |\n", 1)[1])
CANDIDATE = "claude/sol-m9-design-harness"
BASH = "bash"
if os.name == "nt" and (git := shutil.which("git")):
    # The Windows system bash launcher may route to WSL without the PR variables.
    git_bash = Path(git).parent.parent / "bin" / "bash.exe"
    if git_bash.is_file():
        BASH = str(git_bash)


class BranchIsolation(unittest.TestCase):
    def test_pull_request_environment_is_read_only(self):
        self.assertIn("on:\n  pull_request:\n", SOURCE)
        self.assertIn("types: [opened, synchronize, reopened, edited, ready_for_review]", SOURCE)
        self.assertIn("permissions:\n  contents: read\njobs:", SOURCE)
        self.assertIn("HEAD_BRANCH: ${{ github.head_ref }}", SOURCE)
        self.assertIn("BASE_BRANCH: ${{ github.base_ref }}", SOURCE)
        self.assertNotIn("${{", GUARD)

    def check_pair(self, head, base, blocked):
        with self.subTest(head=head, base=base):
            env = {name: os.environ[name] for name in ("PATH", "SYSTEMROOT") if name in os.environ}
            env.update(HEAD_BRANCH=head, BASE_BRANCH=base)
            result = subprocess.run([BASH, "--noprofile", "--norc", "-e", "-c", GUARD],
                                    env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 1 if blocked else 0, result.stderr + result.stdout)
            self.assertEqual("DeepFlare 2.0 is isolated" in result.stdout, blocked)

    def test_main_is_blocked_in_both_directions(self):
        for branch in (CANDIDATE, "df-2-sol", "claude/deepflare-2.0", "claude/deepflare-2.0-legacy"):
            self.check_pair(branch, "main", True)
            self.check_pair("main", branch, True)

    def test_unrelated_and_similarly_named_branches_are_allowed(self):
        for branch in ("claude/layer-quality", CANDIDATE + "-notes", "df-2-solution"):
            self.check_pair(branch, "main", False)
            self.check_pair("main", branch, False)

    def test_candidate_and_integration_branch_can_work_together(self):
        self.check_pair(CANDIDATE, "df-2-sol", False)
        self.check_pair("df-2-sol", CANDIDATE, False)
        self.check_pair(CANDIDATE, "maintenance", False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
