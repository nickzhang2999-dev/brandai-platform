"""Exercise DSH tool calls deterministically, independently of text quality."""
import json
import os
import secrets
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from session_pressure import check_pressure

SNAPSHOT = {"get_selected_product", "get_brand_context", "get_project_context"}
TOOLS = SNAPSHOT | {"preview_objects","query_objects","search_references","read_reference","search_design_memory","read_skill_reference","skill","observe_canvas","read_work_result","inspect_visual","prepare_generation","prepare_edit"}
seen = []


class ModelProtocol(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, model, delta, finish, usage=None):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for part, reason in [(delta, None), ({}, finish)]:
            chunk = {"id": "test", "object": "chat.completion.chunk", "created": 1, "model": model,
                     "choices": [{"index": 0, "delta": part, "finish_reason": reason}]}
            if reason and usage is not None:
                chunk["usage"] = usage
            self.wfile.write(("data: " + json.dumps(chunk) + "\n\n").encode())
        self.wfile.write(b"data: [DONE]\n\n")

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert {x["function"]["name"] for x in req["tools"]} == TOOLS
        seen.append(req)
        step = 1 + sum(m["role"]=="tool" for m in req["messages"][max(i for i,m in enumerate(req["messages"]) if m["role"]=="user")+1:])
        calls = [("skill", {"name":"design-critique"}), ("observe_canvas",{}), ("read_work_result",{}), ("inspect_visual",{}), ("read_skill_reference",{"skill":"design-critique","scene":"visual-review"})]
        loop_test=any(m["role"]=="user" and "BUDGET_LOOP" in str(m.get("content")) for m in req["messages"])
        final_only = req.get("tool_choice") == "none"
        respects_final = any(m["role"]=="user" and "FINAL_OUTPUT" in str(m.get("content")) for m in req["messages"])
        answered = (loop_test and respects_final and final_only) or (not loop_test and step == len(calls)+1)
        if step==6: assert "visual-review" in req["messages"][-1]["content"]
        if step==2: assert '<skill_content name="design-critique">' in req["messages"][-1]["content"]
        if step==4:
            receipt = req["messages"][-1]["content"]
            assert all(value in receipt for value in ("archived-second", "draftNumber", "16:9", "1280", "720"))
        if answered:
            delta={"role":"assistant","content":"READ_OK"}
        else:
            name,args=calls[0] if loop_test else calls[step-1]
            delta={"role":"assistant","tool_calls":[{"index":0,"id":"call_"+str(step),"type":"function","function":{"name":name,"arguments":json.dumps(args)}}]}
        self.reply("protocol", delta, "stop" if answered else "tool_calls")



# A real Rust + DSH execution against an in-process Flash protocol fixture. Only
# the gateway is scripted. Capture actual HTTP requests to account for auxiliary
# summary calls under the same allowance as the designer's turn.
class CompactionGateway(ModelProtocol):
    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert request["model"] == "deepseek-v4.1-flash"
        assert {tool["function"]["name"] for tool in request.get("tools", [])} <= TOOLS
        messages = request["messages"]
        last = json.dumps(messages[-1]["content"])
        wire = json.dumps(messages)
        state = self.server.scenario
        if state["mode"] in {"prune-only", "prune-lost-summary"} and not state["requests"]:
            state["requests"].append(("read", wire))
            delta = {"role": "assistant", "tool_calls": [{"index": 0, "id": "read-work",
                     "type": "function", "function": {"name": "read_work_result", "arguments": "{}"}}]}
            self.reply(request["model"], delta, "tool_calls")
            return
        if "acting as a compaction engine" in last:
            step, answer = "summarize", "Authorized brand reference v1. CHECKPOINT_ACCEPTED."
            if state["mode"] in {"missing-summary-receipt", "prune-lost-summary"}:
                state["requests"].append((step, wire))
                self.close_connection = True
                return
        elif state["phase"] == "seed":
            step, answer = "seed", "REFERENCE_ARCHIVE_OLD " + "older composition evidence. " * 180
        elif state["phase"] == "reopen":
            step, answer = "reopen", "REOPEN_OK"
        elif all(previous[0] != "overflow" for previous in state["requests"]):
            state["requests"].append(("overflow", wire))
            message = json.dumps({"error": {"code": "context_length_exceeded", "message": "maximum context length exceeded"}}).encode()
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(message)
            return
        else:
            step, answer = "continue", "REVIEW_COMPLETE"
        state["requests"].append((step, wire))
        finish = "length" if step == "summarize" and state["mode"] == "truncated-summary" else "stop"
        self.reply(request["model"], {"role": "assistant", "content": answer}, finish)


def check_compaction():
    server = ThreadingHTTPServer(("127.0.0.1", 0), CompactionGateway)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for mode in ["complete", "low-budget", "truncated-summary", "missing-summary-receipt", "prune-only", "prune-lost-summary"]:
            with tempfile.TemporaryDirectory() as root:
                sid = secrets.token_hex(32)
                requests = []
                server.scenario = {"mode": mode, "phase": "seed", "requests": requests}
                env = {**os.environ, "SOL_DSH_HOME": root, "SOL_DSH_MODEL": "deepseek-v4.1-flash",
                       "SOL_DSH_MODEL_URL": f"http://127.0.0.1:{server.server_port}/v1"}

                def turn(prompt, *, resume=False, read_only=False, budget=3, facts=None, stream=False):
                    job = {"sessionId": sid, "prompt": prompt, "facts": facts or {"brand": "approved-brand-v1"},
                           "resume": resume, "readOnly": read_only, "callBudget": budget, "streamEvidence": stream}
                    wire = json.dumps(job) + "\n" + ("true\n" * 120 if stream else "")
                    return subprocess.run([env["SOL_DSH_EXECUTABLE"]], env=env, input=wire,
                                          capture_output=True, text=True, timeout=45, encoding="utf-8")

                if mode in {"prune-only", "prune-lost-summary"}:
                    server.scenario["phase"] = "continue"
                    detail = "ARCHIVE_HEAD " + ("archived datum " * 500) + "MIDDLE_ONLY " + ("datum " * 1500) + "ARCHIVE_TAIL"
                    result = turn("Inspect the authorized design delivery.", facts={"work": [{"detail": detail}]},
                                  stream=True, budget=3 if mode == "prune-only" else 4)
                    steps = [step for step, _ in requests]
                    if mode == "prune-lost-summary":
                        assert result.returncode != 0 and steps == ["read", "overflow", "summarize"], (steps, result.stderr)
                        records = [json.loads(line)["item"] for line in result.stdout.splitlines()]
                        assert any(e["kind"] == "context_compaction" and e["phase"] == "pruned" for e in records)
                        assert sum(e["kind"] == "model_dispatch" for e in records) == 3
                        assert sum(e["kind"] == "model_response" for e in records) == 2
                        assert not any(e["kind"] == "answer_received" for e in records)
                        continue
                    assert result.returncode == 0, (steps, result.stderr)
                    assert steps == ["read", "overflow", "continue"], steps
                    assert "MIDDLE_ONLY" in requests[1][1] and "MIDDLE_ONLY" not in requests[2][1]
                    assert all(token in requests[2][1] for token in ["ARCHIVE_HEAD", "ARCHIVE_TAIL"])
                    output = [json.loads(line) for line in result.stdout.splitlines()]
                    receipt = output[-1]
                    events = [line["item"] for line in output[:-1] if line["op"] == "evidence"]
                    reads = [event.get("tool") for event in events if event["kind"] == "tool_result"]
                    assert reads == ["read_work_result"], reads
                    assert [read["name"] for read in receipt["reads"] if read["source"] == "agent"] == reads
                    assert any(e["kind"] == "context_compaction" and e["phase"] == "pruned" for e in events)
                    assert not any(e.get("purpose") == "compaction" for e in events)
                    assert receipt["text"] == "REVIEW_COMPLETE" and receipt["providerCalls"] == 3
                    assert "compaction/prune" in [item["kind"] for item in receipt["events"]]
                    continue

                seed = turn("Collect earlier authorized reference evidence.")
                assert seed.returncode == 0, seed.stderr
                server.scenario["phase"] = "continue"
                latest = "CHANGE_ONLY_WALL_COLOR_KEEP_DESK_AND_FAN"
                result = turn(latest, resume=True, budget=1 if mode == "low-budget" else 3)
                steps = [step for step, _ in requests]
                assert steps[:2] == ["seed", "overflow"], (mode, steps, result.stderr)
                if mode == "low-budget":
                    assert result.returncode != 0 and steps == ["seed", "overflow"], (steps, result.stderr)
                    continue
                assert steps[2:3] == ["summarize"] and "REFERENCE_ARCHIVE_OLD" in requests[2][1], (steps, result.stderr)
                if mode != "complete":
                    assert result.returncode != 0 and len(requests) == 3, (mode, steps, result.stderr)
                    continue
                assert result.returncode == 0, result.stderr
                receipt = json.loads(result.stdout)
                assert steps == ["seed", "overflow", "summarize", "continue"], steps
                assert receipt["text"] == "REVIEW_COMPLETE" and receipt["providerCalls"] == 3
                assert "compaction/summary" in [event["kind"] for event in receipt["events"]]
                resumed = requests[-1][1]
                assert latest in resumed and "CHECKPOINT_ACCEPTED" in resumed
                assert "REFERENCE_ARCHIVE_OLD" not in resumed

                # Resume from only the persisted session in a different worker home.
                exact_log = Path(root) / sid / "sessions"
                cold_home = Path(root) / "fresh-worker"
                shutil.copytree(exact_log, cold_home / sid / "sessions")
                env["SOL_DSH_HOME"] = str(cold_home)
                restored = turn("", resume=True, read_only=True)
                assert restored.returncode == 0 and len(requests) == 4, restored.stderr
                server.scenario["phase"] = "reopen"
                follow = turn("Reopen the approved design.", resume=True)
                assert follow.returncode == 0, follow.stderr
                assert json.loads(follow.stdout)["text"] == "REOPEN_OK"
                assert len(requests) == 5 and "CHECKPOINT_ACCEPTED" in requests[-1][1]
                assert latest in requests[-1][1] and "REFERENCE_ARCHIVE_OLD" not in requests[-1][1]
        print(json.dumps({"compactionRecovery": "pass", "overflowSummaryAndRetryCalls": 3,
                          "lowBudgetCalls": 1, "truncatedAndLostSummaryRetried": False,
                          "coldResumeCalls": 0, "pruneOnlySummaryCalls": 0}))
    finally:
        server.shutdown()
        server.server_close()


def run():
    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelProtocol)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with tempfile.TemporaryDirectory() as root:
            env = {**os.environ, "SOL_DSH_HOME": root, "SOL_DSH_MODEL": "protocol",
                   "SOL_DSH_MODEL_URL": f"http://127.0.0.1:{server.server_port}/v1"}
            sid = secrets.token_hex(32)
            def invoke(**overrides):
                job = {"sessionId": sid, "prompt": "Check brand", "facts": {"brand": "protocol-brand","work":[{"draftNumber":2,"requestedRatio":"16:9",
                    "files":[{"versionId":"archived-second","width":1280,"height":720}]}]}, **overrides}
                wire=json.dumps(job)+"\n"+("true\n"*120 if job.get("streamEvidence") else "")
                return subprocess.run([env["SOL_DSH_EXECUTABLE"]], env=env, input=wire, text=True,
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
            assert seen[-1]["tool_choice"]=="none" and "model turn budget exhausted" in cap.stderr
            final = invoke(sessionId=secrets.token_hex(32),prompt="BUDGET_LOOP FINAL_OUTPUT",callBudget=2,streamEvidence=True)
            assert final.returncode==0, final.stderr
            lines=[json.loads(line) for line in final.stdout.splitlines()]
            receipt=lines[-1]
            marked=[item["item"] for item in lines[:-1] if item["item"].get("purpose")=="final_output"]
            assert [e["kind"] for e in marked]==["model_dispatch","model_response"]
            assert all(e["call"]==2 for e in marked) and marked[0]["clientRequestId"]==marked[1]["clientRequestId"]
            assert receipt["providerCalls"]==2 and receipt["text"]=="READ_OK" and receipt["skills"]==["design-critique"]
            assert len(seen)==10 and seen[-2].get("tool_choice")!="none" and seen[-1]["tool_choice"]=="none"
            print(json.dumps({"finalOnlyDeliveredAt":2,"loopBudgetStopsAt":2,"scriptedProviderTurns":6,"loadedSkill":"design-critique",
                              "visibleTools": sorted(TOOLS), "restoreProviderCalls": 0, "unknownSessionRejected": True}))
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    run()
    check_compaction()
    check_pressure(ModelProtocol)
