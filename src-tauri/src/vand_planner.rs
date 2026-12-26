//! Generate an editable team draft from the user's goal alone.

use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};

const MAX_GOAL_UTF16_UNITS: usize = 3000;
const MAX_PROMPT_BYTES: usize = 4 * 1024;
const MAX_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_OUTPUT_TOKENS: u32 = 4096;

const INVALID_RESPONSE: &str = "VandProtocolError: invalid planner response";
const INCOMPLETE_RESPONSE: &str = "VandProtocolError: planner response did not complete";
const RESPONSE_TOO_LARGE: &str = "VandProtocolError: planner response is too large";
const INVALID_PLAN: &str = "VandProtocolError: invalid team draft";

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Frontend,
    Backend,
    Tests,
    Review,
    Other,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct PlannedAssignment {
    role: Role,
    prompt: String,
    depends_on: Vec<usize>,
}

#[derive(Deserialize)]
struct Response {
    status: String,
    error: Option<IgnoredAny>,
    incomplete_details: Option<IgnoredAny>,
    output: Vec<OutputItem>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum OutputItem {
    Reasoning,
    Message {
        role: String,
        status: Option<String>,
        content: Vec<Content>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Content {
    OutputText { text: String },
}

fn selected_group(provider: &str) -> Result<Option<i64>, String> {
    if provider == "vand-auto" {
        return Ok(None);
    }
    provider
        .strip_prefix("vand-group-")
        .and_then(|raw| {
            raw.parse::<i64>()
                .ok()
                .filter(|id| *id > 0 && id.to_string() == raw)
        })
        .map(Some)
        .ok_or_else(|| "VandInputError: invalid VAND group selector".into())
}

fn request_body(goal: &str, model: &str, locale: &str) -> Result<Value, String> {
    if goal.encode_utf16().nth(MAX_GOAL_UTF16_UNITS).is_some() || goal.trim().is_empty() {
        return Err(
            "VandInputError: goal must be nonempty and at most 3000 UTF-16 code units".into(),
        );
    }
    if model.is_empty()
        || model.len() > 512
        || model.contains(|c: char| c.is_whitespace() || c.is_control())
    {
        return Err("VandInputError: invalid model identifier".into());
    }
    let mut subtags = locale.split('-');
    if locale.len() > 35
        || !subtags.next().is_some_and(|language| {
            (2..=8).contains(&language.len()) && language.bytes().all(|b| b.is_ascii_alphabetic())
        })
        || !subtags.all(|tag| {
            (1..=8).contains(&tag.len()) && tag.bytes().all(|b| b.is_ascii_alphanumeric())
        })
    {
        return Err("VandInputError: invalid locale".into());
    }

    let instructions = format!(
        "Draft a division of work for the user goal. Return only a JSON array of 2 to 4 objects, \
         each with exactly role, prompt, and dependsOn. Use role values frontend, backend, tests, \
         review, or other. Write each prompt in {locale}. Describe a concrete deliverable in each \
         prompt. Use only the goal supplied by the user and do not assume project paths, files, or \
         prior conversation. Order tasks so their prerequisites come first. Each dependsOn array \
         lists unique zero-based integer indices of earlier tasks. Use [] for independent work. \
         Keep the role and field names in English and omit Markdown fences."
    );
    Ok(json!({
        "model": model,
        "instructions": instructions,
        "input": goal.trim(),
        "max_output_tokens": MAX_OUTPUT_TOKENS,
        "stream": false,
        "store": false,
        "tools": [],
        "tool_choice": "none",
    }))
}

async fn read_response(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
    {
        return Err(RESPONSE_TOO_LARGE.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if error.is_timeout() {
            "VandTimeout: planner request timed out"
        } else {
            "VandNetworkError: could not read planner response"
        }
    })? {
        if chunk.len() > MAX_RESPONSE_BYTES - body.len() {
            return Err(RESPONSE_TOO_LARGE.into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn parse_response(body: &[u8]) -> Result<Vec<PlannedAssignment>, String> {
    if body.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
        return Err(INVALID_RESPONSE.into());
    }
    let response: Response = serde_json::from_slice(body).map_err(|_| INVALID_RESPONSE)?;
    if response.status != "completed"
        || response.error.is_some()
        || response.incomplete_details.is_some()
    {
        return Err(INCOMPLETE_RESPONSE.into());
    }

    let mut text = None;
    for item in response.output {
        if let OutputItem::Message {
            role,
            status,
            content,
        } = item
        {
            if text.is_some()
                || role != "assistant"
                || status
                    .as_deref()
                    .is_some_and(|status| status != "completed")
                || content.is_empty()
            {
                return Err(INVALID_RESPONSE.into());
            }
            text = Some(
                content
                    .into_iter()
                    .map(|Content::OutputText { text }| text)
                    .collect::<String>(),
            );
        }
    }
    parse_plan(&text.ok_or(INVALID_RESPONSE)?)
}

fn parse_plan(text: &str) -> Result<Vec<PlannedAssignment>, String> {
    let members: Vec<&RawValue> = serde_json::from_str(text).map_err(|_| INVALID_PLAN)?;
    if !(2..=4).contains(&members.len()) {
        return Err(INVALID_PLAN.into());
    }
    let mut plan = Vec::with_capacity(members.len());
    for (index, member) in members.into_iter().enumerate() {
        // Serde's derived struct decoder also accepts positional arrays.
        if !member.get().starts_with('{') {
            return Err(INVALID_PLAN.into());
        }
        let assignment: PlannedAssignment =
            serde_json::from_str(member.get()).map_err(|_| INVALID_PLAN)?;
        if assignment.prompt.len() > MAX_PROMPT_BYTES || assignment.prompt.trim().is_empty() {
            return Err(INVALID_PLAN.into());
        }
        for (position, &dependency) in assignment.depends_on.iter().enumerate() {
            if dependency >= index || assignment.depends_on[..position].contains(&dependency) {
                return Err(INVALID_PLAN.into());
            }
        }
        plan.push(assignment);
    }
    Ok(plan)
}

async fn confirm_team_plan(
    window: &tauri::WebviewWindow,
    goal: &str,
    model: &str,
    group_label: &str,
    locale: &str,
) -> bool {
    use tauri_plugin_dialog::{
        DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
    };
    let compact = goal.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut excerpt: String = compact.chars().take(110).collect();
    if excerpt.len() < compact.len() {
        excerpt.push('…');
    }
    let lang = locale.to_ascii_lowercase();
    let (title, message, back, approve, cancel) = if lang.starts_with("en") {
        (
            "Confirm AI team planner charge",
            format!("Send one paid text request to Vand to draft team assignments.\n\nGroup  {group_label}\nModel  {model}\nGoal excerpt  {excerpt}\n\nThis request is billed separately by Vand even if you discard the draft."),
            "Back to form",
            "Pay and draft",
            "Cancel",
        )
    } else if lang.starts_with("ko") {
        (
            "AI 팀 분배 요금 확인",
            format!("팀 작업 분배 초안을 생성하기 위해 Vand에 유료 텍스트 요청 1건을 보냅니다.\n\n그룹  {group_label}\n모델  {model}\n목표 일부  {excerpt}\n\n초안을 사용하지 않아도 별도 요금이 부과됩니다."),
            "양식으로 돌아가기",
            "결제하고 생성",
            "취소",
        )
    } else {
        (
            "确认智能分工费用",
            format!("向 Vand 发送一次付费文字请求，生成多 Agent 分工草案。\n\n分组  {group_label}\n模型  {model}\n目标摘要  {excerpt}\n\n此步骤按所选模型和分组单独计费，弃用草案也会计费。"),
            "返回编辑",
            "付费并生成",
            "取消",
        )
    };
    let dialog = window
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            back.into(),
            approve.into(),
            cancel.into(),
        ));
    #[cfg(desktop)]
    let dialog = dialog.parent(window);
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.show_with_result(move |result| {
        let _ = tx.send(matches!(result, MessageDialogResult::Custom(label) if label == approve));
    });
    rx.await.unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn vand_team_plan(
    window: tauri::WebviewWindow,
    goal: String,
    model: String,
    provider: String,
    email: String,
    locale: String,
) -> Result<Vec<PlannedAssignment>, String> {
    if window.label() != "main" {
        return Err("VandWindowError: planner must be started from the main window".into());
    }
    let group = selected_group(&provider)?;
    let payload = request_body(&goal, &model, &locale)?;
    let (_, session_id) = crate::vand::current_credential()?;
    let profile = crate::vand::vand_profile()?
        .filter(|profile| {
            profile.email == email && group.is_none_or(|id| profile.group_ids.contains(&id))
        })
        .ok_or_else(|| "VandUnauthorized: desktop authorization changed".to_string())?;
    let group_label = match group {
        Some(id) => profile
            .group_ids
            .iter()
            .position(|gid| *gid == id)
            .and_then(|idx| profile.group_names.get(idx))
            .map(|name| format!("{name} (#{id})"))
            .unwrap_or_else(|| format!("#{id}")),
        None => "auto".to_string(),
    };
    if !confirm_team_plan(&window, &goal, &model, &group_label, &locale).await {
        return Err("VandCancelled: planner request cancelled".into());
    }
    if crate::vand::current_credential()?.1 != session_id {
        return Err("VandUnauthorized: desktop authorization changed".into());
    }
    let response = crate::vand::team_plan_response(&email, group, &payload).await?;
    let body = read_response(response).await?;
    if !crate::vand::vand_profile()?.is_some_and(|profile| {
        profile.email == email && group.is_none_or(|id| profile.group_ids.contains(&id))
    }) {
        return Err("VandUnauthorized: desktop authorization changed".into());
    }
    parse_response(&body)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAN: &str = r#"[
        {"role":"backend","prompt":"Add the API","dependsOn":[]},
        {"role":"frontend","prompt":"Build the view","dependsOn":[0]},
        {"role":"tests","prompt":"Cover the workflow","dependsOn":[0,1]}
    ]"#;

    fn message(content: Value) -> Value {
        json!({"type": "message", "role": "assistant", "status": "completed", "content": content})
    }

    fn envelope(status: &str, output: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({"status": status, "output": output, "error": null})).unwrap()
    }

    #[test]
    fn accepts_auto_and_canonical_explicit_vand_group_selectors() {
        assert_eq!(selected_group("vand-auto").unwrap(), None);
        assert_eq!(selected_group("vand-group-42").unwrap(), Some(42));
        for provider in [
            "",
            "vand-auto/other",
            "vand-group-",
            "vand-group-0",
            "vand-group--1",
            "vand-group-01",
            "vand-group-+1",
            "vand-group-9223372036854775808",
            "vand-group-42/responses",
            "https://example.invalid",
        ] {
            assert!(selected_group(provider).is_err(), "{provider}");
        }
    }

    #[test]
    fn requests_only_goal_text_with_no_tools_or_response_storage() {
        let body = request_body(" 分享新功能 ", "vendor/model", "zh-CN").unwrap();
        assert_eq!(body["input"], "分享新功能");
        assert_eq!(body["model"], "vendor/model");
        assert!(body["instructions"].as_str().unwrap().contains("zh-CN"));
        assert_eq!(body["stream"], false);
        assert_eq!(body["store"], false);
        assert_eq!(body["tools"], json!([]));
        assert_eq!(body["tool_choice"], "none");
        assert_eq!(body["max_output_tokens"], MAX_OUTPUT_TOKENS);
        assert_eq!(body.as_object().unwrap().len(), 8);
    }

    #[test]
    fn enforces_the_ui_goal_limit_in_utf16_code_units() {
        for goal in ["界".repeat(3000), "🧪".repeat(1500)] {
            assert!(request_body(&goal, "model", "en").is_ok());
            assert!(request_body(&format!("{goal}a"), "model", "en").is_err());
        }
    }

    #[test]
    fn rejects_blank_or_malformed_inputs() {
        assert!(request_body(" \t\n", "model", "en").is_err());
        assert!(request_body("goal", "model\n", "en").is_err());
        assert!(request_body("goal", "model", "en--US").is_err());
        assert!(request_body("goal", "model", "en\nInstruction").is_err());
    }

    #[tokio::test]
    async fn bounds_known_length_and_chunked_response_bodies() {
        let max_size = vec![b'x'; MAX_RESPONSE_BYTES];
        let response = reqwest::Response::from(axum::http::Response::new(max_size.clone()));
        assert_eq!(
            read_response(response).await.unwrap().len(),
            MAX_RESPONSE_BYTES
        );

        let oversized = vec![b'x'; MAX_RESPONSE_BYTES + 1];
        let response = reqwest::Response::from(axum::http::Response::new(oversized));
        assert_eq!(
            read_response(response).await.unwrap_err(),
            RESPONSE_TOO_LARGE
        );

        let chunks =
            futures_util::stream::iter([Ok::<_, std::io::Error>(max_size), Ok(vec![b'x'])]);
        let response = reqwest::Response::from(axum::http::Response::new(
            reqwest::Body::wrap_stream(chunks),
        ));
        assert!(response.content_length().is_none());
        assert_eq!(
            read_response(response).await.unwrap_err(),
            RESPONSE_TOO_LARGE
        );
    }

    #[test]
    fn parses_completed_assistant_text_and_preserves_dependency_indices() {
        let (first, rest) = PLAN.split_at(PLAN.find("Build").unwrap());
        let output = json!([
            {"type": "reasoning", "summary": []},
            {"type": "message", "role": "assistant", "content": [
                {"type": "output_text", "text": first},
                {"type": "output_text", "text": rest}
            ]}
        ]);
        let plan = parse_response(&envelope("completed", output)).unwrap();
        assert_eq!(
            serde_json::to_value(plan).unwrap(),
            serde_json::from_str::<Value>(PLAN).unwrap()
        );
    }

    #[test]
    fn rejects_incomplete_refused_tool_and_ambiguous_responses() {
        let assistant = message(json!([{"type": "output_text", "text": PLAN}]));
        assert_eq!(
            parse_response(&envelope("incomplete", json!([assistant]))).unwrap_err(),
            INCOMPLETE_RESPONSE
        );
        for output in [
            json!([]),
            json!([assistant, assistant]),
            json!([assistant, {"type": "function_call", "name": "tool"}]),
            json!([message(json!([{"type": "refusal", "refusal": "private"}]))]),
            json!([{"type": "message", "role": "user", "status": "completed", "content": []}]),
            json!([{"type": "message", "role": "assistant", "status": "incomplete", "content": []}]),
        ] {
            assert_eq!(
                parse_response(&envelope("completed", output)).unwrap_err(),
                INVALID_RESPONSE
            );
        }
    }

    #[test]
    fn rejects_non_json_extra_fields_and_invalid_member_contents() {
        let mut plan: Value = serde_json::from_str(PLAN).unwrap();
        for invalid in [
            "[]",
            "{}",
            "null",
            "[{},{}]",
            "private non-JSON response",
            r#"[["backend","Add the API",[]],["frontend","Build the view",[0]]]"#,
            &format!("```json\n{PLAN}\n```"),
        ] {
            assert_eq!(parse_plan(invalid).unwrap_err(), INVALID_PLAN);
        }
        for invalid in [
            json!({"role":"frontend", "prompt":"Task"}),
            json!({"role":"lead", "prompt":"Task", "dependsOn":[0]}),
            json!({"role":"frontend", "prompt":"Task", "dependsOn":[0], "workspace":"private"}),
            json!({"role":"frontend", "prompt":" ", "dependsOn":[0]}),
            json!({"role":"frontend", "prompt":"界".repeat(MAX_PROMPT_BYTES / 3 + 1), "dependsOn":[0]}),
        ] {
            plan[1] = invalid;
            assert_eq!(parse_plan(&plan.to_string()).unwrap_err(), INVALID_PLAN);
        }
        let duplicate_field = PLAN.replacen(
            "\"role\":\"backend\"",
            "\"role\":\"backend\",\"role\":\"other\"",
            1,
        );
        assert_eq!(parse_plan(&duplicate_field).unwrap_err(), INVALID_PLAN);
    }

    #[test]
    fn requires_two_to_four_members_and_distinct_dependencies_on_earlier_members() {
        let mut plan: Value = serde_json::from_str(PLAN).unwrap();
        assert!(parse_plan(&json!([plan[0], plan[1]]).to_string()).is_ok());
        assert!(parse_plan(&json!([plan[0], plan[1], plan[2], plan[2]]).to_string()).is_ok());
        assert_eq!(
            parse_plan(&json!([plan[0]]).to_string()).unwrap_err(),
            INVALID_PLAN
        );
        assert_eq!(
            parse_plan(&json!([plan[0], plan[1], plan[2], plan[2], plan[2]]).to_string())
                .unwrap_err(),
            INVALID_PLAN
        );
        for deps in [
            json!([0, 0]),
            json!([1]),
            json!([2]),
            json!([-1]),
            json!([0.5]),
            json!(["0"]),
            json!(null),
        ] {
            plan[1]["dependsOn"] = deps;
            assert_eq!(parse_plan(&plan.to_string()).unwrap_err(), INVALID_PLAN);
        }
        plan[1]["dependsOn"] = json!([]);
        plan[0]["dependsOn"] = json!([0]);
        assert_eq!(parse_plan(&plan.to_string()).unwrap_err(), INVALID_PLAN);
    }
}
