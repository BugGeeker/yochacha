//! 导出与服务共用路由声明。此处不能打开数据库或启动任务。
use crate::http::router;
use serde_json::{Value, json};

pub(crate) fn document() -> Value {
    let (_, spec) = router::api().split_for_parts();
    let mut doc = serde_json::to_value(spec).unwrap();
    doc["info"] = json!({
        "title": "Yochacha API",
        "version": env!("CARGO_PKG_VERSION"),
        "description": "私人画廊 · 本地接口文档。使用当前浏览器的登录会话。写入接口需要 X-Yochacha 请求头。"
    });
    doc["tags"] = json!(
        [
            "服务状态",
            "账号与会话",
            "画廊与筛选",
            "个人收藏",
            "创作者",
            "厂牌",
            "作品集与共享",
            "媒体",
            "导入",
            "处理任务",
            "备份与恢复",
            "用户与设置"
        ]
        .map(|name| json!({"name":name}))
    );
    doc["components"]["securitySchemes"] = json!({
        "session":{"type":"apiKey","in":"cookie","name":"__Host-yo_session","description":"未启用 Secure 的本地开发模式使用 yo_session"},
        "setup":{"type":"apiKey","in":"header","name":"X-Setup-Token"}
    });
    doc["security"] = json!([{"session":[]}]);
    doc["components"]["responses"]["Error"] = json!({
        "description":"业务错误或请求提取失败",
        "content":{"application/json":{"schema":{"type":"object","required":["code","message","requestId"],"properties":{
            "code":{"type":"string"},"message":{"type":"string"},"requestId":{"type":"string"}
        }}},"text/plain":{"schema":{"type":"string"}}}
    });
    let mut throttled = doc["components"]["responses"]["Error"].clone();
    throttled["headers"] = json!({"Retry-After":{"description":"Seconds until the next attempt","schema":{"type":"integer","minimum":1}}});
    let mut login_conflict = doc["components"]["responses"]["Error"].clone();
    login_conflict["content"]["application/json"]["schema"]["properties"]["challenge"] = json!({"$ref":"#/components/schemas/LoginChallenge","description":"Replacement proof challenge for pow_upgrade only."});
    for (path, methods) in doc["paths"].as_object_mut().unwrap() {
        let group = match path.split('/').nth(2).unwrap() {
            "health" | "status" => "服务状态",
            "sessions" | "me" | "setup" | "vault" => "账号与会话",
            "favorites" => "个人收藏",
            "creators" | "profile-images" => "创作者",
            "studios" => "厂牌",
            "collections" | "shared" => "作品集与共享",
            "assets" | "media" => "媒体",
            "fnos" | "imports" => "导入",
            "jobs" | "job-batches" | "events" => "处理任务",
            "admin"
                if matches!(
                    path.as_str(),
                    "/api/admin/users"
                        | "/api/admin/users/{id}"
                        | "/api/admin/users/{id}/fnos-import"
                        | "/api/admin/settings"
                        | "/api/admin/storage"
                        | "/api/admin/cdn"
                        | "/api/admin/cdn/probe"
                ) =>
            {
                "用户与设置"
            }
            "admin" => "备份与恢复",
            _ => "画廊与筛选",
        };
        for (method, op) in methods.as_object_mut().unwrap() {
            op["tags"] = json!([group]);
            if let Some(body) = op.get_mut("requestBody") {
                describe_bytes(body);
            }
            for response in op["responses"].as_object_mut().unwrap().values_mut() {
                // OpenAPI 3.1 要求内联响应包含 description，utoipa 6 会省略空值。
                if response.get("$ref").is_none() && response.get("description").is_none() {
                    response["description"] = json!("");
                }
                describe_bytes(response);
            }
            let id = op["operationId"].as_str().unwrap().to_owned();
            match id.as_str() {
                "health" | "getLoginChallenge" | "login" | "logout" | "setup" | "recover"
                | "getStatus" => op["security"] = json!([]),
                "listBackups" | "clearBackup" | "stopBackup" | "startUpload" | "uploadStatus"
                | "uploadChunk" | "finishUpload" | "previewRestore" | "startRestore"
                | "restoreStatus" => op["security"] = json!([{"session":[]},{"setup":[]}]),
                _ => {}
            }
            if id == "login" {
                for code in ["410", "413"] {
                    op["responses"][code] = json!({"$ref":"#/components/responses/Error"});
                }
            }
            if method != "get" {
                op.as_object_mut().unwrap().entry("parameters").or_insert(json!([])).as_array_mut().unwrap()
                    .push(json!({"in":"header","name":"X-Yochacha","required":true,"schema":{"type":"string","enum":["1"]}}));
            }
            for code in ["400", "401", "403", "404", "409", "500", "503"] {
                if code == "503" && matches!(id.as_str(), "health" | "getStatus" | "restoreStatus")
                {
                    continue;
                }
                op["responses"][code] = json!({"$ref":"#/components/responses/Error"});
            }
            if matches!(id.as_str(), "getLoginChallenge" | "login") {
                op["responses"]["429"] = throttled.clone();
            }
            if id == "login" {
                op["responses"]["409"] = login_conflict.clone();
            }
        }
    }
    doc
}

// Vec<u8> 在 JSON 中是数组。以下内容类型直接传输字节，客户端保留 Blob 或原生流。
fn describe_bytes(message: &mut Value) {
    let Some(content) = message.get_mut("content").and_then(Value::as_object_mut) else {
        return;
    };
    for (mime, media) in content {
        if matches!(
            mime.as_str(),
            "application/octet-stream"
                | "application/zip"
                | "image/*"
                | "video/*"
                | "application/pdf"
        ) {
            media["schema"] = json!({"type": "string", "format": "binary"});
        }
    }
}

#[test]
fn binary_and_event_contracts() {
    let doc = document();
    let paths = &doc["paths"];
    let bytes = json!({"type": "string", "format": "binary"});
    for path in [
        "/api/imports/{batch}/items/{asset}",
        "/api/admin/backup-uploads/{id}/chunks/{idx}",
    ] {
        assert_eq!(
            paths[path]["put"]["requestBody"]["content"]["application/octet-stream"]["schema"],
            bytes
        );
    }
    for (path, mime) in [
        (
            "/api/collections/{id}/downloads/{downloadId}",
            "application/zip",
        ),
        ("/api/assets/{id}/variants/{version}", "image/*"),
        ("/api/assets/{id}/variants/{version}", "video/*"),
        (
            "/api/admin/backups/{id}/download",
            "application/octet-stream",
        ),
    ] {
        let responses = &paths[path]["get"]["responses"];
        for status in ["200", "206"] {
            assert_eq!(responses[status]["content"][mime]["schema"], bytes);
        }
        assert!(responses["416"]["headers"]["Content-Range"].is_object());
    }
    assert!(
        paths["/api/events"]["get"]["responses"]["200"]["content"]["text/event-stream"].is_object()
    );
}
