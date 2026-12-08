//! Canonical JSON for signing and hashing (a strict subset of RFC 8785 / JCS).
//!
//! * object keys sorted by UTF-16 code unit order (what JS `Array.prototype.sort` on strings does);
//! * no insignificant whitespace; strings escaped exactly like `JSON.stringify` (and serde_json);
//! * numbers must be integers with |n| <= 2^53 - 1: floats are rejected so the Rust and JS encoders can never disagree
//!   about number formatting. Percentages and ratios in a rule set are integers (permille).
//!
//! The TypeScript twin is `apps/desktop/src/utils/rules/canonical.ts`; `packages/shared/moderation/vectors/canonical.json`
//! pins both.

use serde_json::Value;
use std::cmp::Ordering;

const MAX_SAFE: i64 = 9_007_199_254_740_991;
const MAX_DEPTH: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CanonError {
    NonInteger,
    OutOfRange,
    TooDeep,
}

pub fn canonicalize(v: &Value) -> Result<String, CanonError> {
    let mut out = String::new();
    write(v, &mut out, 0)?;
    Ok(out)
}

fn cmp_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn write(v: &Value, out: &mut String, depth: usize) -> Result<(), CanonError> {
    if depth > MAX_DEPTH {
        return Err(CanonError::TooDeep);
    }
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                if !(-MAX_SAFE..=MAX_SAFE).contains(&i) {
                    return Err(CanonError::OutOfRange);
                }
                out.push_str(&i.to_string());
            } else if let Some(u) = n.as_u64() {
                if u > MAX_SAFE as u64 {
                    return Err(CanonError::OutOfRange);
                }
                out.push_str(&u.to_string());
            } else {
                return Err(CanonError::NonInteger);
            }
        }
        Value::String(s) => out.push_str(&serde_json::to_string(s).expect("string always serialises")),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write(x, out, depth + 1)?;
            }
            out.push(']');
        }
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort_by(|a, b| cmp_utf16(a, b));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).expect("key always serialises"));
                out.push(':');
                write(&m[k.as_str()], out, depth + 1)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sorts_and_compacts() {
        let v = json!({"b":1,"a":[true,null,"x"],"c":{"z":2,"y":3}});
        assert_eq!(canonicalize(&v).unwrap(), r#"{"a":[true,null,"x"],"b":1,"c":{"y":3,"z":2}}"#);
    }

    #[test]
    fn utf16_order_not_utf8_order() {
        // U+10000 is the surrogate pair D800 DC00 in UTF-16, which sorts BEFORE U+FF5E; in UTF-8 / code point
        // order it sorts AFTER. Canonical order is UTF-16 (what JS sorts by).
        let v: Value = serde_json::from_str("{\"\u{10000}\":1,\"\u{FF5E}\":2}").unwrap();
        let s = canonicalize(&v).unwrap();
        assert!(s.find('\u{10000}').unwrap() < s.find('\u{FF5E}').unwrap());
    }

    #[test]
    fn rejects_floats_and_big() {
        assert_eq!(canonicalize(&json!(1.5)), Err(CanonError::NonInteger));
        assert_eq!(canonicalize(&json!(9_007_199_254_740_992u64)), Err(CanonError::OutOfRange));
        assert!(canonicalize(&json!(-9_007_199_254_740_991i64)).is_ok());
    }

    #[test]
    fn escapes_like_json_stringify() {
        let v = json!("a\"b\\c\n\u{1}é");
        assert_eq!(canonicalize(&v).unwrap(), "\"a\\\"b\\\\c\\n\\u0001é\"");
    }
}
