"""Check DSH's proactive trimming with successful, metered Flash responses."""
import json
import os
import secrets
import subprocess
import tempfile
import threading
from http.server import ThreadingHTTPServer


def check_pressure(model_protocol):
    class MeteredGateway(model_protocol):
        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            assert self.path == "/v1/chat/completions" and request["model"] == "deepseek-v4.1-flash"
            self.server.requests.append(request)
            if len(self.server.requests) == 1:
                delta = {"role": "assistant", "tool_calls": [{"index": 0, "id": "archived",
                         "type": "function", "function": {"name": "read_work_result", "arguments": "{}"}}]}
                count = self.server.prompt_tokens
                self.reply(request["model"], delta, "tool_calls", usage={
                    "prompt_tokens": count, "completion_tokens": 10, "total_tokens": count + 10})
            else:
                self.reply(request["model"], {"role": "assistant", "content": "FINAL"}, "stop")

    server = ThreadingHTTPServer(("127.0.0.1", 0), MeteredGateway)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    archive = "ARCHIVE_START" + "x" * 10000 + "ORIGINAL_MIDDLE" + "y" * 10000 + "ARCHIVE_END"
    try:
        # Same tool output in both cases. Only the previous successful response's
        # provider-reported usage varies. No overflow error or retry is injected.
        for prompt_tokens, expect_prune in [(32000, False), (42000, True)]:
            server.requests, server.prompt_tokens = [], prompt_tokens
            with tempfile.TemporaryDirectory() as root:
                env = {**os.environ, "SOL_DSH_HOME": root, "SOL_DSH_MODEL": "deepseek-v4.1-flash",
                       "SOL_DSH_MODEL_URL": f"http://127.0.0.1:{server.server_port}/v1"}
                job = {"sessionId": secrets.token_hex(32), "prompt": "Review the archived version.",
                       "facts": {"work": {"description": archive}}, "streamEvidence": True, "callBudget": 3}
                run = subprocess.run([env["SOL_DSH_EXECUTABLE"]], env=env,
                                     input=json.dumps(job) + "\n" + "true\n" * 50,
                                     text=True, capture_output=True, timeout=35)
                assert run.returncode == 0, run.stderr
                frames = [json.loads(line) for line in run.stdout.splitlines()]
                evidence = [frame["item"] for frame in frames if frame.get("op") == "evidence"]
                stages = [e["phase"] for e in evidence if e["kind"] == "context_compaction"]
                assert stages == (["pruned"] if expect_prune else []), (prompt_tokens, stages)
                assert len(server.requests) == frames[-1]["providerCalls"] == 2
                responses = [e["status"] for e in evidence if e["kind"] == "model_response"]
                assert responses == [200, 200] and frames[-1]["text"] == "FINAL"
                assert [e["tool"] for e in evidence if e["kind"] == "tool_result"] == ["read_work_result"]
                assert not any(e.get("purpose") == "compaction" for e in evidence)
                visible = server.requests[-1]["messages"][-1]["content"]
                assert "ARCHIVE_START" in visible and "ARCHIVE_END" in visible
                assert ("ORIGINAL_MIDDLE" not in visible) == expect_prune
                assert ("tool result middle pruned" in visible) == expect_prune
        print(json.dumps({"proactivePressure": "pass", "providerErrors": 0,
                          "callsPerTurn": 2, "modelSummaries": 0, "toolExecutionsPerTurn": 1}))
    finally:
        server.shutdown()
        server.server_close()
