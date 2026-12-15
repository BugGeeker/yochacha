use axum::http::{HeaderMap, header};
use std::{collections::HashMap, sync::LazyLock};

static MESSAGES: LazyLock<HashMap<&'static str, [String; 4]>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../web/src/messages.json"))
        .expect("invalid translations")
});

tokio::task_local! { pub(super) static LANGUAGE: &'static str; }

fn supported(value: &str) -> Option<&'static str> {
    let tag = value.trim().to_ascii_lowercase();
    Some(match tag.split('-').next()? {
        "zh" if tag
            .split('-')
            .any(|v| matches!(v, "tw" | "hant" | "hk" | "mo")) =>
        {
            "zh-TW"
        }
        "zh" => "zh-CN",
        "ja" => "ja-JP",
        "ko" => "ko-KR",
        "en" => "en-US",
        _ => return None,
    })
}

pub(super) fn choose(account: Option<&str>, headers: &HeaderMap) -> &'static str {
    if let Some(value) = account.and_then(supported) {
        return value;
    }
    let mut best = (0.0, "en-US");
    for item in headers
        .get_all(header::ACCEPT_LANGUAGE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
    {
        let mut parts = item.split(';');
        let Some(locale) = parts.next().and_then(supported) else {
            continue;
        };
        let q = parts.next().map_or(1.0, |v| {
            v.trim()
                .strip_prefix("q=")
                .and_then(|n| n.parse::<f32>().ok())
                .unwrap_or(0.0)
        });
        if q > best.0 && q <= 1.0 {
            best = (q, locale);
        }
    }
    best.1
}

pub(crate) fn translated(key: &str) -> Option<&str> {
    let values = MESSAGES.get(key)?;
    let index = match LANGUAGE.try_with(|v| *v).unwrap_or("en-US") {
        "zh-CN" => return Some(key),
        "zh-TW" => 0,
        "ja-JP" => 2,
        "ko-KR" => 3,
        _ => 1,
    };
    let text = values[index].as_str();
    (!text.trim().is_empty()).then_some(text)
}

pub(crate) fn message(key: &str) -> &str {
    translated(key).unwrap_or_else(|| translated("请求未完成").expect("missing error fallback"))
}

pub(crate) fn notice(key: &str) -> &str {
    translated(key).unwrap_or_else(|| translated("处理提示").expect("missing notice fallback"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preferences() {
        let mut h = HeaderMap::new();
        assert_eq!(choose(None, &h), "en-US");
        h.insert(
            header::ACCEPT_LANGUAGE,
            "fr, zh-CN;q=0, zh-Hant;q=0.8, ja;q=0.2".parse().unwrap(),
        );
        assert_eq!(choose(None, &h), "zh-TW");
        assert_eq!(choose(Some("ko-KR"), &h), "ko-KR");
        assert_eq!(message("请重新登录"), MESSAGES["请重新登录"][1]);
    }

    #[tokio::test]
    async fn historical_messages_follow_the_reader() {
        for locale in ["zh-CN", "zh-TW", "en-US", "ja-JP", "ko-KR"] {
            LANGUAGE
                .scope(locale, async {
                    for key in [
                        "服务中断，请重试",
                        "后台任务中断",
                        "主文件校验未通过，保留全部文件",
                        "无法安全转换 AVIF，已保留原文件",
                    ] {
                        assert_eq!(notice(key), translated(key).unwrap());
                        assert_eq!(message(key) == key, locale == "zh-CN");
                    }
                    assert_eq!(message("旧版未知错误"), translated("请求未完成").unwrap());
                    assert_eq!(notice("legacy"), translated("处理提示").unwrap());
                    assert_eq!(translated("旧版未知错误"), None);
                })
                .await;
        }
    }
}
