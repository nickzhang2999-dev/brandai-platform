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
// Includes the three initial snapshot reads. Further requests must not reach
// the host, but the current turn can still return its answer or clarification.
const READ_BUDGET: usize = 24;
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
const METHOD_TOOLS: [&str; 2] = ["read_omni_method", "search_omni_methods"];

// Only the worker can opt an eligible turn in. Neither a previous session nor
// a loaded skill grants access on its own. Never propagate worker credentials.
fn methods_enabled(job: &Value) -> bool {
    let facts = &job["facts"];
    facts["access"] == "suggest"
        && facts["referencePlanning"] == true
        && facts["omniMethods"] == true
        && job["readOnly"] != true
        && job["repairOnly"] != true
}

fn tool_surface(methods: bool, facts: &Value) -> Vec<&'static str> {
    let mut tools = TOOLS.to_vec();
    if object_tool_denial(facts, "prepare_edit").is_some() {
        tools.retain(|tool| *tool != "prepare_edit");
    }
    if methods {
        tools.extend(METHOD_TOOLS);
        tools.sort_unstable();
    }
    tools
}

// The SDK accepts extra root properties. Reject them before crossing the
// process boundary. The worker enforces the vocabulary and resolves opaque refs.
fn method_arg_error(name: &str, args: &Value) -> Option<&'static str> {
    let invalid = if name == "search_omni_methods" { "invalid_query" } else { "invalid_request" };
    let Some(fields) = args.as_object() else { return Some(invalid) };
    let valid = if name == "search_omni_methods" {
        fields.contains_key("q") && fields.iter().all(|(key, value)| {
            let Some(text) = value.as_str() else { return false };
            let max_len = match key.as_str() {
                "q" | "constraint" => 200,
                "medium" => 80,
                "validation" => return matches!(text, "hypothesis" | "supported_in_context" | "contested"),
                _ => return false,
            };
            !text.trim().is_empty() && text.encode_utf16().count() <= max_len
        })
    } else {
        fields.len() == 1 && args["methodRef"].as_str().is_some_and(|s| {
            s.len() == 26 && s.starts_with("M-")
                && s.bytes().skip(2).all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
        })
    };
    (!valid).then_some(invalid)
}

// The model sees the same turn-local restriction that the callback enforces.
// Older hosts omit availability flags and still enforce their own handler scope.
fn object_tool_denial(facts: &Value, name: &str) -> Option<&'static str> {
    let disabled = |key: &str| facts.get(key).is_some_and(|value| value != true);
    match name {
        // The object-preview channel cannot deliver an image edit instruction.
        "prepare_edit" if facts["objectPreview"] == true =>
            Some("本轮只能预演画布对象的修改。请用 preview_objects 核对真实变更。需要改动图片内容时请让设计师选择原图并转到对话改图。"),
        "query_objects" if disabled("objectQuery") =>
            Some("本轮不开放对象查询。需要画布依据时可用 observe_canvas 核对获准范围，未知属性不要猜测。"),
        "preview_objects" if facts["access"] != "prepare-edit" || disabled("objectPreview") =>
            Some(match facts["access"].as_str() {
                Some("suggest") => "本轮不开放对象预演。设计新稿可用制作技能提交 design.items，讨论创意时直接给建议。",
                Some("review") => "本轮不开放对象预演。根据已核实的证据给出审阅建议，注明缺少的依据。",
                _ => "本轮不开放对象预演。只在当前授权范围内答复，不要重试或声称已修改画布。",
            }),
        _ => None,
    }
}

// Only missing turn-local prerequisites are recoverable. Never turn a rejected read into
// a successful observation, disclose a target, or let history authorize this turn.
fn skill_gate(scope: &str, facts: &Value, loaded: &[String], p: &Value) -> Result<Option<Value>> {
    if p["sessionId"] != scope {
        return Err("read outside the admitted snapshot".into());
    }
    let name = p["name"].as_str().unwrap_or("");
    if matches!(name, "prepare_generation" | "prepare_edit") && p["args"] != json!({}) {
        return Err("read outside the admitted snapshot".into());
    }
    if let Some(next) = object_tool_denial(facts, name) {
        return Ok(Some(json!({"status":"denied","code":"access_denied","recoverable":false,"next":next})));
    }
    let choices: &[&str] = match name {
        "prepare_generation" => &["brand-poster", "product-imagery", "product-detail", "brand-campaign"],
        "prepare_edit" => &["design-critique", "targeted-revision"],
        "read_reference" | "search_references" | "search_omni_methods" | "read_omni_method" => &["design-research"],
        "preview_objects" => &["targeted-revision"],
        "read_skill_reference" => {
            let token = |s: &str| !s.is_empty() && s.len() <= 48 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
            let skill = p["args"]["skill"].as_str().unwrap_or("");
            let scene = p["args"]["scene"].as_str().unwrap_or("");
            if !token(skill) || !token(scene) {
                return Err("scene outside the loaded skill".into());
            }
            &[skill]
        }
        "query_objects" | "search_design_memory" if loaded.is_empty() => {
            return Ok(Some(json!({"status":"denied","code":"skill_required","recoverable":true,
                "next":"本轮先用 skill 加载与任务相关的技能，再在原权限与剩余额度内重试。"})));
        }
        _ => return Ok(None),
    };
    if loaded.iter().any(|s| choices.contains(&s.as_str())) {
        return Ok(None);
    }
    Ok(Some(json!({"status":"denied","code":"skill_required","recoverable":true,
        "loadOneOf":choices,"next":"本轮先用 skill 加载所需技能之一，再在原权限与剩余额度内重试。"})))
}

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
    read_attempts: usize,
    sequence: u64,
    events: Vec<Value>,
    answer: Option<String>,
    end_reason: Option<TurnEndReason>,
    stream: bool,
    repair: bool,
    method_reads_open: bool,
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
        if self.read_attempts >= READ_BUDGET {
            return Ok(json!({"status":"limit", "finishTurn":true,
                "next":"本轮读取已结束。只根据已有证据给出答复，资料不足时提问。不要声称未执行的修改已完成。"}));
        }
        self.read_attempts += 1;
        let name = p["name"].as_str().unwrap_or("");
        let method = METHOD_TOOLS.contains(&name);
        if method && !self.method_reads_open {
            return Ok(json!({"status":"disabled"}));
        }
        if let Some(denial) = skill_gate(&self.scope, &self.facts, &self.loaded, p)? {
            return Ok(denial);
        }
        if method {
            if let Some(status) = method_arg_error(name, &p["args"]) {
                return Ok(json!({"status":status}));
            }
        }
        if method || matches!(name, "read_reference" | "search_references" | "search_design_memory" | "query_objects" | "preview_objects") {
            let research = matches!(name, "read_reference" | "search_references");
            self.calls.push(json!({"name":name,"source":"agent"}));
            if research && self.facts["referencePlanning"] != true {
                return Ok(json!({"status":"disabled"}));
            }
            println!("{}", json!({"op":name,"args":p["args"]}));
            io::stdout().flush()?;
            let mut line = String::new();
            io::stdin().lock().take(96 * 1024).read_line(&mut line)?;
            if !line.ends_with('\n') { return Err("incomplete tool response".into()); }
            if method && line.trim_end_matches(['\r', '\n']).len() > 32 * 1024 {
                return Ok(json!({"status":"unavailable"}));
            }
            return Ok(serde_json::from_str(&line)?);
        }
        if p["name"] == "read_skill_reference" {
            let skill = p["args"]["skill"].as_str().unwrap_or("");
            let scene = p["args"]["scene"].as_str().unwrap_or("");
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
        let rewritten = e.pointer("/surfaceOp/op").and_then(Value::as_str) == Some("replace");
        if kind == "tool/call" && !rewritten {
            if let (Some(id), Some(name)) = (e["data"]["callId"].as_str(), e["data"]["name"].as_str()) {
                if TOOLS.contains(&name) || (self.method_reads_open && METHOD_TOOLS.contains(&name)) {
                    self.evidence(json!({"kind":"tool_start","tool":name,"seq":seq}))?;
                    self.tool_names.insert(id.into(), name.into());
                }
            }
        }
        // DSH re-emits a previously executed result when the pruner replaces its text.
        // A history rewrite cannot count as a new execution or grant skill access.
        if kind == "tool/result" && !rewritten {
            let msg = &e["data"]["message"];
            let name = msg["toolCallId"].as_str().and_then(|id| self.tool_names.remove(id)).unwrap_or_else(|| "unknown".into());
            let skill = msg["toolCallId"].as_str().and_then(|id| self.skill_calls.get(id));
            let outcome = if METHOD_TOOLS.contains(&name.as_str()) || matches!(name.as_str(), "search_references" | "read_reference" | "search_design_memory"
                | "prepare_generation" | "prepare_edit" | "preview_objects" | "query_objects" | "read_skill_reference") {
                msg.pointer("/content/0/text").and_then(Value::as_str)
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .and_then(|v| v["status"].as_str().map(str::to_owned))
            } else { None };
            self.evidence(json!({"kind":"tool_result","tool":name,"skill":skill,"error":msg["isError"].as_bool(),"outcome":outcome,"seq":seq}))?;
            if let Some(skill) = msg["toolCallId"].as_str().and_then(|id| self.skill_calls.remove(id)) {
                let prefix = format!("<skill_content name=\"{}\">", skill);
                if name == "skill" && msg["isError"] == false && msg.pointer("/content/0/text")
                    .and_then(Value::as_str)
                    .is_some_and(|text| text.starts_with(&prefix))
                {
                    self.loaded.push(skill);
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
                    if !matches!(method, "session/prompt" | "session/wait") {
                        return Err("read outside the admitted snapshot".into());
                    }
                    let mut result = self.read_tool(&v["params"])?;
                    if v["params"]["name"] == "query_objects" && result["status"] == "ok" {
                        let left = READ_BUDGET.saturating_sub(self.read_attempts);
                        if left == 0 {
                            result["finishTurn"] = json!(true);
                            result["next"] = json!("已到本轮读取上限。仅按已有证据答复或提问。");
                        } else if left <= 4 {
                            result["next"] = json!(format!("本轮剩余 {left} 次工具调用。优先回答所选对象的问题，避免遍历其他图层。"));
                        }
                    }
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
    let methods = methods_enabled(&v);
    if methods { cmd.env("SOL_DSH_METHOD_LOOKUP", "1"); }
    if v["streamEvidence"] == true { cmd.env("SOL_STREAM_EVIDENCE","1"); }
    for (name, key) in [("query_objects", "SOL_DSH_QUERY_DENIED"), ("preview_objects", "SOL_DSH_PREVIEW_DENIED"),
                        ("prepare_edit", "SOL_DSH_EDIT_DENIED")] {
        if let Some(next) = object_tool_denial(&v["facts"], name) {
            cmd.env(key, next);
        }
    }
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
        read_attempts: 0,
        sequence: 0,
        events: vec![],
        answer: None,
        end_reason: None,
        stream: false,
        repair,
        method_reads_open: false,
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
        || hello["tools"] != json!(tool_surface(methods, &v["facts"]))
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
    rt.method_reads_open = methods;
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
    fn method_reads_require_an_explicit_current_suggestion_scope() {
        let job = json!({"facts":{"referencePlanning":true,"omniMethods":true,"access":"suggest"}});
        assert!(methods_enabled(&job));
        let mut expected = TOOLS.to_vec();
        expected.extend(["search_omni_methods", "read_omni_method"]);
        expected.sort_unstable();
        assert_eq!(tool_surface(true, &job["facts"]), expected);
        assert_eq!(tool_surface(false, &job["facts"]), TOOLS);
        for field in ["repairOnly", "readOnly"] {
            let mut denied = job.clone();
            denied[field] = json!(true);
            assert!(!methods_enabled(&denied));
        }
        for (field, value) in [
            ("referencePlanning", json!(false)), ("omniMethods", json!(false)),
            ("omniMethods", json!("true")), ("access", json!("review")),
            ("access", json!("prepare-edit")), ("access", Value::Null),
        ] {
            let mut denied = job.clone();
            denied["facts"][field] = value;
            assert!(!methods_enabled(&denied));
        }
        assert!(!methods_enabled(&json!({"facts":{"referencePlanning":true,"access":"suggest"}})));
    }

    #[test]
    fn only_opaque_method_refs_and_valid_search_fields_reach_the_host() {
        let search = "search_omni_methods";
        let read = "read_omni_method";
        let opaque = "M-1234567890abcdef12345678";
        assert_eq!(method_arg_error(search, &json!({"q":"系列","medium":"海报","constraint":"构图","validation":"hypothesis"})), None);
        assert_eq!(method_arg_error(read, &json!({"methodRef":opaque})), None);
        for args in [
            json!({}), json!({"q":" "}), json!({"q":"系列","limit":2}),
            json!({"q":"系列","validation":"all"}), json!({"q":"系列","medium":false}),
            json!({"q":"x".repeat(201)}), json!({"q":"系列","medium":"👍".repeat(41)}),
        ] {
            assert_eq!(method_arg_error(search, &args), Some("invalid_query"));
        }
        for args in [
            json!({"methodRef":opaque,"version":1}), json!({"methodRef":opaque,"url":"not-allowed"}),
            json!({"methodRef":"M-123"}), json!({"methodRef":"R-1234567890abcdef12345678"}),
            json!({"methodRef":"M-1234567890ABCDEF12345678"}), json!({"method_id":"em_1"}),
        ] {
            assert_eq!(method_arg_error(read, &args), Some("invalid_request"));
        }
    }

    #[test]
    fn a_missing_skill_can_be_loaded_but_not_inherited_or_substituted() {
        let facts = json!({"access":"prepare-edit", "canvas":{"id":"private"}});
        for (tool, args, skill) in [
            ("prepare_generation", json!({}), "brand-poster"),
            ("prepare_edit", json!({}), "design-critique"),
            ("preview_objects", json!({"operations":[]}), "targeted-revision"),
            ("search_references", json!({"query":"test"}), "design-research"),
            ("read_reference", json!({"ref":"R-test"}), "design-research"),
            ("search_omni_methods", json!({"q":"系列"}), "design-research"),
            ("read_omni_method", json!({"methodRef":"M-1234567890abcdef12345678"}), "design-research"),
            ("read_skill_reference", json!({"skill":"brand-poster","scene":"hero"}), "brand-poster"),
        ] {
            let p = json!({"sessionId":"current","name":tool,"args":args});
            for loaded in [vec![], vec!["brand-guidance".into()]] {
                let denied = skill_gate("current", &facts, &loaded, &p).unwrap().unwrap();
                assert_eq!(denied["status"], "denied");
                assert_eq!(denied["code"], "skill_required");
                assert_eq!(denied["recoverable"], true);
                assert!(denied["loadOneOf"].as_array().unwrap().contains(&json!(skill)));
                assert!(denied.get("target").is_none() && denied.get("mayPropose").is_none());
            }
            assert!(skill_gate("current", &facts, &[skill.into()], &p).unwrap().is_none());
            assert!(skill_gate("other", &facts, &[skill.into()], &p).is_err());
        }
    }

    #[test]
    fn loading_a_skill_cannot_grant_access_or_relax_arguments() {
        let facts = json!({"access":"review"});
        let p = json!({"sessionId":"s","name":"preview_objects","args":{}});
        let denial = skill_gate("s", &facts, &["targeted-revision".into()], &p).unwrap().unwrap();
        assert_eq!(denial["code"], "access_denied");
        assert_eq!(denial["recoverable"], false);
        for (tool, skill) in [
            ("prepare_generation", "product-detail"),
            ("prepare_generation", "brand-campaign"),
            ("prepare_generation", "product-imagery"),
            ("prepare_edit", "targeted-revision"),
        ] {
            let mut p = json!({"sessionId":"s","name":tool,"args":{}});
            assert!(skill_gate("s", &facts, &[skill.into()], &p).unwrap().is_none());
            assert_eq!(scoped_read("s", &facts, &p).unwrap()["mayPropose"], false);
            p["args"] = json!({"projectId":"other"});
            assert!(skill_gate("s", &facts, &[], &p).is_err());
        }
        let path = json!({"sessionId":"s","name":"read_skill_reference",
            "args":{"skill":"brand-poster","scene":"../private"}});
        assert!(skill_gate("s", &facts, &[], &path).is_err());
    }

    #[test]
    fn object_preview_cannot_grant_an_image_edit() {
        let req = json!({"sessionId":"s","name":"prepare_edit","args":{}});
        for skill in ["targeted-revision", "design-critique"] {
            let loaded = [skill.into()];
            let canvas = json!({"access":"prepare-edit","objectPreview":true,"objectQuery":true});
            assert!(!tool_surface(false, &canvas).contains(&"prepare_edit"));
            assert!(tool_surface(false, &canvas).contains(&"preview_objects"));
            let denied = skill_gate("s", &canvas, &loaded, &req).unwrap().unwrap();
            assert_eq!(denied["code"], "access_denied");
            assert!(denied["next"].as_str().unwrap().contains("对话改图"));
            assert!(denied.get("target").is_none());
            let image = json!({"access":"prepare-edit","objectPreview":false});
            assert!(tool_surface(false, &image).contains(&"prepare_edit"));
            assert!(skill_gate("s", &image, &loaded, &req).unwrap().is_none());
            assert_eq!(scoped_read("s", &image, &req).unwrap()["mayPropose"], true);
        }
    }

    #[test]
    fn object_capabilities_are_independent_and_cannot_expand_access() {
        let loaded = ["targeted-revision".into()];
        let preview = json!({"sessionId":"s","name":"preview_objects","args":{}});
        let query = json!({"sessionId":"s","name":"query_objects","args":{}});
        for (facts, request) in [
            (json!({"access":"suggest","objectPreview":true}), &preview),
            (json!({"access":"review","objectPreview":true}), &preview),
            (json!({"access":"prepare-edit","objectPreview":false,"objectQuery":true}), &preview),
            (json!({"access":"prepare-edit","objectPreview":true,"objectQuery":false}), &query),
            (json!({"access":"prepare-edit","objectPreview":"true"}), &preview),
            (json!({"access":"prepare-edit","objectQuery":null}), &query),
        ] {
            let denial = skill_gate("s", &facts, &loaded, request).unwrap().unwrap();
            assert_eq!(denial["code"], "access_denied");
            assert_eq!(denial["recoverable"], false);
            assert!(denial["next"].is_string());
            assert!(denial.get("loadOneOf").is_none());
        }
        for facts in [json!({"access":"prepare-edit"}), json!({"access":"prepare-edit","objectPreview":true,"objectQuery":true})] {
            for request in [&preview, &query] {
                assert!(skill_gate("s", &facts, &loaded, request).unwrap().is_none());
            }
        }
    }

    #[test]
    fn project_reads_need_a_current_skill_without_forcing_a_specific_one() {
        for tool in ["query_objects", "search_design_memory"] {
            let p = json!({"sessionId":"s","name":tool,"args":{}});
            assert_eq!(skill_gate("s", &json!({}), &[], &p).unwrap().unwrap()["code"], "skill_required");
            assert!(skill_gate("s", &json!({}), &["design-research".into()], &p).unwrap().is_none());
        }
    }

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
