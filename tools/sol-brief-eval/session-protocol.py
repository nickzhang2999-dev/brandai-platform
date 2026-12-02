"""Exercise DSH tool calls deterministically, independently of text quality."""
import json
import os
import secrets
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SNAPSHOT = {"get_selected_product", "get_brand_context", "get_project_context"}
TOOLS = SNAPSHOT | {"search_references","read_reference","search_design_memory","read_skill_reference","skill","observe_canvas","read_work_result","inspect_visual","prepare_generation","prepare_edit"}
seen = []


class ModelProtocol(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert {x["function"]["name"] for x in req["tools"]} == TOOLS
        seen.append(req)
        step = 1 + sum(m["role"]=="tool" for m in req["messages"][max(i for i,m in enumerate(req["messages"]) if m["role"]=="user")+1:])
        calls = [("skill", {"name":"design-critique"}), ("observe_canvas",{}), ("read_work_result",{}), ("inspect_visual",{}), ("read_skill_reference",{"skill":"design-critique","scene":"visual-review"})]
        loop_test=any(m["role"]=="user" and "BUDGET_LOOP" in str(m.get("content")) for m in req["messages"])
        answered = not loop_test and step == len(calls)+1
        if step==6: assert "visual-review" in req["messages"][-1]["content"]
        if step==2: assert '<skill_content name="design-critique">' in req["messages"][-1]["content"]
        if step==4: assert "archived-second" in req["messages"][-1]["content"]
        if answered:
            delta={"role":"assistant","content":"READ_OK"}
        else:
            name,args=calls[0] if loop_test else calls[step-1]
            delta={"role":"assistant","tool_calls":[{"index":0,"id":"call_"+str(step),"type":"function","function":{"name":name,"arguments":json.dumps(args)}}]}
        chunks = [{"delta": delta, "finish_reason": None},
                  {"delta": {}, "finish_reason": "stop" if answered else "tool_calls"}]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for choice in chunks:
            wire = {"id": "test", "object": "chat.completion.chunk", "created": 1, "model": "protocol",
                    "choices": [{"index": 0, **choice}]}
            self.wfile.write(("data: " + json.dumps(wire) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")


def run():
    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelProtocol)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory() as root:
            env = {**os.environ, "SOL_DSH_HOME": root, "SOL_DSH_MODEL": "protocol",
                   "SOL_DSH_MODEL_URL": f"http://127.0.0.1:{server.server_port}/v1"}
            sid = secrets.token_hex(32)
            def invoke(**overrides):
                job = {"sessionId": sid, "prompt": "Check brand", "facts": {"brand": "protocol-brand","work":[{"versionId":"archived-second"}]}, **overrides}
                return subprocess.run([env["SOL_DSH_EXECUTABLE"]], env=env, input=json.dumps(job), text=True,
                                      capture_output=True, timeout=35, encoding="utf-8")
            first = invoke()
            assert first.returncode == 0, first.stderr
            result = json.loads(first.stdout)
            assert len(result["libraryRevision"])==64 and int(result["libraryRevision"],16)>0
            assert result["text"] == "READ_OK"
            assert result["providerCalls"]==6
            assert result["skills"] == ["design-critique"]
            assert [r["name"] for r in result["reads"] if r["source"]=="agent"] == ["observe_canvas","read_work_result","inspect_visual","read_skill_reference"]
            assert {r["name"] for r in result["reads"] if r["source"] == "snapshot"} == SNAPSHOT
            assert len(seen) == 6
            restored = invoke(resume=True, readOnly=True)
            assert restored.returncode == 0, restored.stderr
            assert json.loads(restored.stdout)["recoveryToolCalls"] == 0
            missing = invoke(sessionId=secrets.token_hex(32), resume=True, readOnly=True)
            assert missing.returncode != 0 and len(seen) == 6
            cap = invoke(sessionId=secrets.token_hex(32),prompt="BUDGET_LOOP",callBudget=2)
            assert cap.returncode != 0 and len(seen)==8,(cap.returncode,len(seen))
            print(json.dumps({"loopBudgetStopsAt":2,"scriptedProviderTurns":6,"loadedSkill":"design-critique",
                              "visibleTools": sorted(TOOLS), "restoreProviderCalls": 0, "unknownSessionRejected": True}))
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
