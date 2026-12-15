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

pub(crate) fn message(key: &str) -> &str {
    let locale = LANGUAGE.try_with(|v| *v).unwrap_or("en-US");
    let index = match locale {
        "zh-CN" => return key,
        "zh-TW" => 0,
        "ja-JP" => 2,
        "ko-KR" => 3,
        _ => 1,
    };
    if let Some(values) = MESSAGES.get(key) {
        return &values[index];
    }
    if key.is_ascii() {
        return key;
    }
    "Request failed"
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
}
