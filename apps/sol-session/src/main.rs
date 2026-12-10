use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MODEL_OUTPUT_TOKENS: usize = 3072;
const FLASH_OUTPUT_TOKENS: usize = 16_384;
const TOOLS: [&str; 15] = [
    "get_brand_context",
    "get_project_context",
    "get_selected_product",
    "inspect_visual",
    "observe_canvas",
    "prepare_edit",
    "prepare_generation",
    "preview_objects",
    "query_objects",
    "read_reference",
    "read_skill_reference",
    "read_work_result",
    "search_design_memory",
    "search_references",
    "skill",
];

fn scoped_read(scope: &str, facts: &Value, params: &Value) -> Result<Value> {
    if params["sessionId"] != scope || params["args"] != json!({}) {
        return Err("read outside the admitted snapshot".into());
    }
    Ok(match params["name"].as_str() {
        Some("get_selected_product") => {
            json!({"product":facts["product"],"approvedCopy":facts["approvedCopy"]})
        }
        Some("get_brand_context") => json!({"brand":facts["brand"],"rules":facts["rules"],"ruleStrengths":facts["ruleStrengths"]}),
        Some("get_project_context") => {
            json!({"goal":facts["goal"],"audience":facts["audience"],"visualRequirements":facts["visualRequirements"]})
        }
        Some("prepare_edit") => json!({"mayPropose": facts["access"] == "prepare-edit", "target":facts["canvas"], "approvalRequired":true, "executed":false}),
        Some("prepare_generation") => json!({"mayPropose": facts["access"] == "suggest", "target":facts["canvas"], "approvalRequired":true, "executed":false}),
        Some("observe_canvas") => facts["canvas"].clone(),
        Some("read_work_result") => facts["work"].clone(),
        Some("inspect_visual") => facts["vision"].clone(),
        _ => return Err("unapproved tool".into()),
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TurnEndReason {
    Completed,
    MaxTokens,
    ContextWindowExceeded,
    ResponseTransport,
    ResponseProtocol,
    Other,
}

impl TurnEndReason {
    fn from_event(reason: &Value) -> Self {
        match (reason["kind"].as_str(), reason["error"]["code"].as_str()) {
            (Some("completed"), _) => Self::Completed,
            (Some("max-tokens"), _) => Self::MaxTokens,
            (Some("error"), Some("CONTEXT_WINDOW_EXCEEDED")) => Self::ContextWindowExceeded,
            (Some("error"), Some("TRANSPORT")) => Self::ResponseTransport,
            (Some("error"), Some("PI_AI_ERROR")) => Self::ResponseProtocol,
            _ => Self::Other,
        }
    }
}

struct Runtime {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    scope: String,
    facts: Value,
    calls: Vec<Value>,
    sequence: u64,
    events: Vec<Value>,
    answer: Option<String>,
    end_reason: Option<TurnEndReason>,
    stream: bool,
    repair: bool,
    tool_names: std::collections::HashMap<String, String>,
    skill_calls: std::collections::HashMap<String, String>,
    loaded: Vec<String>,
}
impl Drop for Runtime {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Runtime {
    fn send(&mut self, value: &Value) -> Result<()> {
        serde_json::to_writer(&mut self.input, value)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        Ok(())
    }
    fn evidence(&self, item: Value) -> Result<()> {
        if !self.stream { return Ok(()); }
        println!("{}", json!({"op":"evidence","item":item}));
        io::stdout().flush()?;
        let mut ack = String::new();
        io::stdin().lock().take(128).read_line(&mut ack)?;
        if ack.trim() != "true" { return Err("evidence not committed".into()); }
        Ok(())
    }
    fn read_tool(&mut self, p: &Value) -> Result<Value> {
        if self.repair { return Err("tools disabled during output repair".into()); }
        if self.calls.len() >= 24 {
            return Err("tool budget exceeded".into());
        }
        let name = p["name"].as_str().unwrap_or("");
        if matches!(name, "read_reference" | "search_references" | "search_design_memory" | "query_objects" | "preview_objects") {
            let research = matches!(name, "read_reference" | "search_references");
            if name == "preview_objects" && (self.facts["access"] != "prepare-edit" || !self.loaded.iter().any(|s| s == "targeted-revision")) { return Ok(json!({"status":"denied"})); }
            if p["sessionId"] != self.scope || self.loaded.is_empty() ||
                (research && !self.loaded.iter().any(|s| s == "design-research")) {
                return Ok(json!({"status":"denied"}));
            }
            self.calls.push(json!({"name":name,"source":"agent"}));
            if research && self.facts["referencePlanning"] != true {
                return Ok(json!({"status":"disabled"}));
            }
            println!("{}", json!({"op":name,"args":p["args"]}));
            io::stdout().flush()?;
            let mut line = String::new();
            io::stdin().lock().take(96 * 1024).read_line(&mut line)?;
            if !line.ends_with('\n') { return Err("incomplete tool response".into()); }
            return Ok(serde_json::from_str(&line)?);
        }
        if p["name"] == "read_skill_reference" {
            let token = |s: &str| !s.is_empty() && s.len() <= 48 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
            let skill = p["args"]["skill"].as_str().unwrap_or("");
            let scene = p["args"]["scene"].as_str().unwrap_or("");
            if p["sessionId"] != self.scope || !token(skill) || !token(scene) || !self.loaded.iter().any(|s| s == skill) {
                return Err("scene outside the loaded skill".into());
            }
            let root = PathBuf::from(env::var("SOL_DSH_SIDECAR")?).canonicalize()?;
            let root = root.parent().ok_or("no skill root")?.join("skills").join(skill).join("references");
            let path = root.join(format!("{scene}.md")).canonicalize()?;
            if !path.starts_with(root.canonicalize()?) || fs::metadata(&path)?.len() > 8192 {
                return Err("invalid scene document".into());
            }
            let content = fs::read_to_string(path)?;
            self.calls.push(json!({"name":"read_skill_reference","source":"agent","skill":skill,"scene":scene}));
            return Ok(json!({"skill":skill,"scene":scene,"content":content}));
        }
        let allowed: &[&str] = match p["name"].as_str() {
            Some("prepare_generation") => &["brand-poster", "product-imagery", "product-detail", "brand-campaign"],
            Some("prepare_edit") => &["design-critique", "targeted-revision"],
            _ => &[],
        };
        if !allowed.is_empty() && !self.loaded.iter().any(|skill| allowed.contains(&skill.as_str())) {
            return Err("proposal outside the loaded skill".into());
        }
        let data = scoped_read(&self.scope, &self.facts, p)?;
        self.calls
            .push(json!({"name":p["name"],"source":p["source"].as_str().unwrap_or("agent")}));
        Ok(data)
    }
    fn event(&mut self, p: &Value) -> Result<()> {
        if p["sessionId"] != self.scope {
            return Err("unexpected session".into());
        }
        let e = &p["event"];
        let seq = e["seq"].as_u64().ok_or("event without sequence")?;
        let kind = e["type"].as_str().ok_or("event without type")?;
        if !self.events.is_empty() && seq <= self.sequence {
            return Err("out of order session event".into());
        }
        self.sequence = seq;
        if self.events.len() >= 192 {
            return Err("session event limit".into());
        }
        self.events.push(json!({"seq":seq,"kind":kind}));
        let compaction_phase = match kind {
            "compaction/prune" => Some("pruned"),
            "compaction/start" => Some("started"),
            "compaction/summary" => Some("summarized"),
            "compaction/end" if e["data"].get("error").is_some() => Some("failed"),
            "compaction/end" => Some("completed"),
            _ => None,
        };
        if let Some(phase) = compaction_phase {
            // The encrypted DSH log retains the surface. Only metadata belongs in the journal.
            self.evidence(json!({"kind":"context_compaction","phase":phase,"seq":seq}))?;
        }
        if kind == "tool/call" {
            if let (Some(id), Some(name)) = (e["data"]["callId"].as_str(), e["data"]["name"].as_str()) {
                if TOOLS.contains(&name) { self.tool_names.insert(id.into(), name.into()); }
            }
        }
        // DSH re-emits a previously executed result when the pruner replaces its text.
        // A history rewrite cannot count as a new execution or grant skill access.
        if kind == "tool/result" && e.pointer("/surfaceOp/op").and_then(Value::as_str) != Some("replace") {
            let msg = &e["data"]["message"];
            let name = msg["toolCallId"].as_str().and_then(|id| self.tool_names.remove(id)).unwrap_or_else(|| "unknown".into());
            let skill = msg["toolCallId"].as_str().and_then(|id| self.skill_calls.get(id));
            let outcome = if matches!(name.as_str(), "search_references" | "read_reference" | "search_design_memory") {
                msg.pointer("/content/0/text").and_then(Value::as_str)
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .and_then(|v| v["status"].as_str().map(str::to_owned))
            } else { None };
            self.evidence(json!({"kind":"tool_result","tool":name,"skill":skill,"error":msg["isError"].as_bool(),"outcome":outcome,"seq":seq}))?;
            if let Some(name) = msg["toolCallId"].as_str().and_then(|id| self.skill_calls.remove(id))
            {
                let prefix = format!("<skill_content name=\"{}\">", name);
                if msg.pointer("/content/0/text")
                    .and_then(Value::as_str)
                    .is_some_and(|text| text.starts_with(&prefix))
                {
                    self.loaded.push(name);
                }
            }
        }
        if kind == "assistant/message" {
            let blocks = e.pointer("/data/message/content").and_then(Value::as_array);
            if let Some(blocks) = blocks {
                for block in blocks {
                    if block["type"] == "tool-call" && block["name"] == "skill" {
                        if let (Some(id), Some(args)) =
                            (block["id"].as_str(), block["arguments"].as_str())
                        {
                            let args: Value = serde_json::from_str(args).unwrap_or(Value::Null);
                            if let Some(name) = args["name"].as_str() {
                                self.skill_calls.insert(id.into(), name.into());
                            }
                        }
                    }
                }
                let text: String = blocks
                    .iter()
                    .filter(|b| b["type"] == "text")
                    .filter_map(|b| b["text"].as_str())
                    .collect();
                if !text.is_empty() {
                    if !blocks.iter().any(|b| b["type"] == "tool-call") {
                        self.evidence(json!({"kind":"answer_received","bytes":text.len(),"seq":seq}))?;
                    }
                    self.answer = Some(text);
                }
            }
        }
        if kind == "turn/end" {
            self.end_reason = Some(TurnEndReason::from_event(&e["data"]["reason"]));
        }
        Ok(())
    }
    fn rpc(&mut self, id: u32, method: &str, params: Value) -> Result<Value> {
        self.send(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        loop {
            let mut line = String::new();
            let n = (&mut self.output).take(512 * 1024).read_line(&mut line)?;
            if n == 0 || !line.ends_with('\n') {
                return Err("invalid sidecar frame".into());
            }
            let v: Value = serde_json::from_str(&line)?;
            match v["method"].as_str() {
                Some("sol/evidence") => {
                    if !self.stream { return Err("unexpected evidence".into()); }
                    self.evidence(v["params"].clone())?;
                    self.send(&json!({"jsonrpc":"2.0","id":v["id"],"result":true}))?;
                }
                Some("sol/read") => {
                    let result = self.read_tool(&v["params"])?;
                    self.send(&json!({"jsonrpc":"2.0","id":v["id"],"result":result}))?;
                }
                Some("session.event") => self.event(&v["params"])?,
                Some("session.status") => {}
                Some(_) => return Err("unrecognized sidecar operation".into()),
                None if v["id"] == id && v.get("result").is_some() => {
                    return Ok(v["result"].clone())
                }
                None => return Err(format!("DSH rejected {method}").into()),
            }
        }
    }
}
fn run() -> Result<Value> {
    let mut line = String::new();
    io::stdin().lock().take(64 * 1024).read_line(&mut line)?;
    let v: Value = serde_json::from_str(&line)?;
    let scope = v["sessionId"].as_str().ok_or("session missing")?;
    if scope.len() != 64 || !scope.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid session".into());
    }
    let root = PathBuf::from(env::var("SOL_DSH_HOME")?);
    if !root.is_absolute() {
        return Err("absolute session root required".into());
    }
    let dir = root.join(scope);
    let work = root.join("work");
    fs::create_dir_all(&work)?;
    if v["resume"] == true {
        if !dir.is_dir() {
            return Err("session directory missing".into());
        }
    } else {
        fs::create_dir_all(&root)?;
        fs::create_dir(&dir)?;
    }
    let mut cmd = Command::new(env::var("SOL_DSH_NODE")?);
    cmd.arg(env::var("SOL_DSH_SIDECAR")?)
        .env_clear()
        .current_dir(&work);
    for key in [
        "SYSTEMROOT",
        "WINDIR",
        "SOL_DSH_MODULE_ROOT",
        "SOL_DSH_MODEL_URL",
        "SOL_DSH_MODEL",
        "SOL_PILOT_MEDIA_EXPIRES_AT",
    ] {
        if let Ok(value) = env::var(key) {
            cmd.env(key, value);
        }
    }
    let budget = v["callBudget"].as_u64().unwrap_or(8);
    if !(1..=8).contains(&budget) {
        return Err("invalid model budget".into());
    }
    let repair = v["repairOnly"] == true;
    if repair && (budget != 1 || v["resume"] != true) { return Err("invalid repair scope".into()); }
    if repair { cmd.env("SOL_REPAIR_ONLY","1"); }
    if v["streamEvidence"] == true { cmd.env("SOL_STREAM_EVIDENCE","1"); }
    cmd.env("SOL_DSH_CALL_BUDGET", budget.to_string());
    cmd.env("HOME", &dir)
        .env("USERPROFILE", &dir)
        .env("DSH_HOME", &dir);
    if let Ok(key) = env::var("SOL_PILOT_TEXT_KEY") {
        cmd.env("SOL_LOCAL_INFERENCE_KEY", key).env("SOL_PILOT_TEXT_BOUND", "1");
        if let Ok(url) = env::var("SOL_LUNA_TOOLS_BASE_URL") {
            cmd.env("SOL_LUNA_TOOLS_BASE_URL", url);
        }
    } else {
        cmd.env("SOL_LOCAL_INFERENCE_KEY", "local-only");
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()?;
    let mut rt = Runtime {
        input: child.stdin.take().unwrap(),
        output: BufReader::new(child.stdout.take().unwrap()),
        child,
        scope: scope.into(),
        facts: v["facts"].clone(),
        calls: vec![],
        sequence: 0,
        events: vec![],
        answer: None,
        end_reason: None,
        stream: false,
        repair,
        tool_names: Default::default(),
        skill_calls: Default::default(),
        loaded: vec![],
    };
    let model = env::var("SOL_DSH_MODEL")?;
    // Flash uses this limit for its reasoning and its final answer in the same turn.
    let output_tokens = match model.as_str() {
        "deepseek-v4.1-flash" => FLASH_OUTPUT_TOKENS,
        _ => MODEL_OUTPUT_TOKENS,
    };
    let hello = rt.rpc(
        1,
        "initialize",
        json!({"cwd":work,"model":model,"provider":"sol-pilot","maxTokens":output_tokens}),
    )?;
    if hello["serverInfo"]["name"] != "deepseek-harness-sdk-runtime"
        || hello["tools"] != json!(TOOLS)
    {
        return Err("incorrect SDK or tool surface".into());
    }
    let session = json!({"sessionId":scope});
    if v["resume"] == true {
        rt.rpc(2, "session/resume", session.clone())?;
    }
    if !rt.calls.is_empty() {
        return Err("unexpected tool execution during recovery".into());
    }
    if v["readOnly"] == true {
        if v["resume"] != true {
            return Err("recovery requires an existing session".into());
        }
        rt.rpc(5, "shutdown", json!({}))?;
        if !rt.child.wait()?.success() {
            return Err("sidecar shutdown failed".into());
        }
        return Ok(json!({"sessionId":scope,"recoveryToolCalls":0,"events":rt.events}));
    }
    // A resumed session may replay old events. Only this turn may authorize a proposal.
    rt.loaded.clear();
    rt.skill_calls.clear();
    rt.tool_names.clear();
    rt.answer = None;
    rt.end_reason = None;
    rt.events.clear();
    rt.stream = v["streamEvidence"] == true;
    let prompt = v["prompt"].as_str().ok_or("no admitted prompt")?;
    let accepted = rt.rpc(
        3,
        "session/prompt",
        json!({"sessionId":scope,"contentBlocks":[{"type":"text","text":prompt}]}),
    )?;
    rt.rpc(4, "session/wait", session)?;
    let shutdown = rt.rpc(5, "shutdown", json!({}))?;
    if !rt.child.wait()?.success() {
        return Err("sidecar shutdown failed".into());
    }
    match rt.end_reason {
        Some(TurnEndReason::Completed) if rt.answer.is_some() => {}
        Some(TurnEndReason::MaxTokens) => return Err("model output limit reached".into()),
        Some(TurnEndReason::ContextWindowExceeded) => {
            return Err("model context window exceeded".into());
        }
        _ if shutdown["budgetDenied"] == true => return Err("model turn budget exhausted".into()),
        Some(TurnEndReason::ResponseTransport) => return Err("model response transport failed".into()),
        Some(TurnEndReason::ResponseProtocol) => return Err("model response protocol failed".into()),
        _ => return Err("no completed assistant reply".into()),
    }
    Ok(
        json!({"sessionId":scope,"version":hello["version"],"libraryRevision":hello["libraryRevision"],"messageId":accepted["messageId"],
        "seq":rt.sequence,"events":rt.events,"reads":rt.calls,"skills":rt.loaded,"providerCalls":shutdown["providerCalls"],"text":rt.answer,"model":model}),
    )
}
fn main() {
    match run() {
        Ok(out) => println!("{out}"),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_context_and_output_limits_from_other_failures() {
        assert_eq!(
            TurnEndReason::from_event(&json!({"kind":"error","error":{"code":"CONTEXT_WINDOW_EXCEEDED"}})),
            TurnEndReason::ContextWindowExceeded
        );
        assert_eq!(
            TurnEndReason::from_event(&json!({"kind":"max-tokens"})),
            TurnEndReason::MaxTokens
        );
        assert_eq!(
            TurnEndReason::from_event(&json!({"kind":"error","error":{
                "code":"PI_AI_ERROR","message":"CONTEXT_WINDOW_EXCEEDED"
            }})),
            TurnEndReason::ResponseProtocol
        );
        assert_eq!(
            TurnEndReason::from_event(&json!({"kind":"error","error":{"code":"TRANSPORT"}})),
            TurnEndReason::ResponseTransport
        );
    }

    #[test]
    fn reads_only_admitted_fields_in_current_session() {
        let facts = json!({"brand":"B","product":"P","private":"hidden"});
        for op in TOOLS.into_iter().filter(|op| !matches!(*op, "skill" | "read_skill_reference" | "read_reference" | "search_references" | "search_design_memory" | "query_objects" | "preview_objects")) {
            let value = scoped_read(
                "current",
                &facts,
                &json!({"sessionId":"current","name":op,"args":{}}),
            )
            .unwrap();
            assert!(value.get("private").is_none());
        }
        for (sid, op, args) in [
            ("other", "get_brand_context", json!({})),
            ("current", "get_brand_context", json!({"projectId":"other"})),
            ("current", "generate_image", json!({})),
            ("current", "shell", json!({})),
        ] {
            assert!(scoped_read(
                "current",
                &facts,
                &json!({"sessionId":sid,"name":op,"args":args})
            )
            .is_err());
        }
    }
}
