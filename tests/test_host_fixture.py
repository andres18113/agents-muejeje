"""The host fixture must distinguish the requested route from cached or unrelated replies."""

from pathlib import Path
import runpy
import unittest

harness = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/verify-hosts.py"))


class FixtureTests(unittest.TestCase):
    def test_only_the_matching_successful_tool_result_counts(self):
        block = dict(type="tool_result", tool_use_id="toolu_delegate", content=[dict(type="text", text="expected")])
        payload = dict(messages=[dict(role="user", content=[block])])
        result = harness["tool_result"]
        self.assertEqual(result(payload, "delegate"), "expected")
        self.assertEqual(result(payload, "capabilities"), "")
        block["is_error"] = True
        self.assertEqual(result(payload, "delegate"), "")
        block.update(is_error=False, type="text")
        self.assertEqual(result(payload, "delegate"), "")

    def test_cached_answers_and_wrong_endpoints_fail(self):
        route = harness["ExpectedReply"]("responses")
        self.assertFalse(route.accepts(route.answer))
        self.assertNotEqual(route.serve("messages"), route.answer)
        self.assertFalse(route.accepts(route.answer))
        self.assertTrue(route.accepts(route.serve("responses")))
        other = harness["ExpectedReply"]("responses")
        other.serve("responses")
        self.assertFalse(other.accepts(route.answer))


if __name__ == "__main__":
    unittest.main()
