//! Bot-token hygiene for the Discord importer (`electron/discord-import/redact.ts`).
//!
//! The token is the user's own Discord bot credential. It lives only in the
//! encrypted vault and in the `Authorization` header of requests to discord.com.
//! It must never appear in a log line, an IPC error or anything shown or
//! reported. Two layers: errors are built from controlled text (status,
//! Discord's numeric code), and anything that might embed text from elsewhere
//! goes through [`redact_text`] first.

use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

pub const REDACTED: &str = "[redacted-token]";

/// Discord bot token shape: `<base64 id>.<timestamp>.<hmac>`, url-safe base64 parts.
static TOKEN_SHAPE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}").unwrap());
static BOT_HEADER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"Bot\s+[A-Za-z0-9._-]{8,}").unwrap());
static BOT_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^bot\s+").unwrap());
static TOKEN_CHARS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9._-]{20,200}$").unwrap());

/// Replace the exact token, any fragment of it, and anything token-shaped.
pub fn redact_text(text: &str, token: Option<&str>) -> String {
    let mut out = text.to_owned();
    if let Some(t) = token.filter(|t| t.len() >= 8) {
        out = out.replace(t, REDACTED);
        // Fragments: a library may chop the token across a message.
        for part in t.split('.') {
            if part.len() >= 8 {
                out = out.replace(part, REDACTED);
            }
        }
    }
    let out = TOKEN_SHAPE.replace_all(&out, REDACTED);
    BOT_HEADER.replace_all(&out, format!("Bot {REDACTED}").as_str()).into_owned()
}

/// What the user may paste: a bare token, optionally with a "Bot " prefix and stray whitespace.
pub fn normalize_bot_token(input: Option<&Value>) -> Option<String> {
    let mut t = input?.as_str()?.trim().to_owned();
    if BOT_PREFIX.is_match(&t) {
        t = BOT_PREFIX.replace(&t, "").trim().to_owned();
    }
    // Strict: only the characters a Discord token can contain, a sane length.
    TOKEN_CHARS.is_match(&t).then_some(t)
}

/// A Discord snowflake id (decimal string). Anything else is never put in a URL.
pub fn is_snowflake_str(v: &str) -> bool {
    (15..=25).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit())
}

pub fn is_snowflake(v: Option<&Value>) -> bool {
    v.and_then(Value::as_str).is_some_and(is_snowflake_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discord_import::testkit::TOKEN;
    use serde_json::json;

    #[test]
    fn redact_text_removes_the_token_its_parts_and_token_shaped_strings() {
        let mut parts = TOKEN.split('.');
        let (a, b, c) = (parts.next().unwrap(), parts.next().unwrap(), parts.next().unwrap());
        for t in [
            format!("oops {TOKEN}"),
            format!("Authorization: Bot {TOKEN}"),
            format!("part {a}"),
            format!("{b}.{c}"),
            concat!("other MTk4NjIyNDgzNDcxOTI1MjQ4", ".", "Cn-Wsg", ".", "dQw4w9WgXcQ_abcdefghijklmnopq").to_owned(),
        ] {
            let out = redact_text(&t, Some(TOKEN));
            assert!(!out.contains(a), "{out}");
            assert!(!out.contains(c), "{out}");
            assert!(!out.contains("Cn-Wsg"), "{out}");
        }
        assert_eq!(redact_text("Bot abcdefgh12345", None), format!("Bot {REDACTED}"));
        assert_eq!(redact_text("nothing to hide", Some(TOKEN)), "nothing to hide");
    }

    #[test]
    fn normalize_bot_token_is_strict() {
        assert_eq!(normalize_bot_token(Some(&json!(TOKEN))).as_deref(), Some(TOKEN));
        assert_eq!(normalize_bot_token(Some(&json!(format!("  Bot {TOKEN}\n")))).as_deref(), Some(TOKEN));
        assert_eq!(normalize_bot_token(Some(&json!(format!("bOt   {TOKEN}")))).as_deref(), Some(TOKEN));
        assert_eq!(normalize_bot_token(Some(&json!(""))), None);
        assert_eq!(normalize_bot_token(Some(&json!("has space.in.it_xxxxxxxxxxxxxxxxxxxxxxx"))), None);
        assert_eq!(normalize_bot_token(Some(&json!("x".repeat(201)))), None);
        assert_eq!(normalize_bot_token(Some(&json!("x".repeat(200)))).map(|t| t.len()), Some(200));
        assert_eq!(normalize_bot_token(Some(&json!(123))), None);
        assert_eq!(normalize_bot_token(Some(&json!("short"))), None);
        assert_eq!(normalize_bot_token(None), None);
    }

    #[test]
    fn snowflakes_are_15_to_25_digits_only() {
        assert!(is_snowflake(Some(&json!("800000000000000001"))));
        for v in [json!(""), json!("1"), json!("12345678901234x"), json!(9_007_199_254_740_991u64), Value::Null, json!("../1234567890123456"), json!("1234567890123456789012345 ")] {
            assert!(!is_snowflake(Some(&v)), "{v}");
        }
        assert!(!is_snowflake(None));
        assert!(is_snowflake_str(&"9".repeat(25)));
        assert!(!is_snowflake_str(&"9".repeat(26)));
    }
}
