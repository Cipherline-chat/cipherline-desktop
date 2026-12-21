//! Small JavaScript-semantics helpers the port needs so Electron's TypeScript
//! (`electron/discord-import/*.ts`) and this crate agree on edge cases: `typeof`
//! checks on untyped Discord JSON, `Array.from(str).slice(n)`, `Date.parse`,
//! `toISOString`, `encodeURIComponent`, 32-bit bitwise operators.

use serde_json::Value;

/// `str(v, max)` in snapshot.ts: the first `max` characters of a string, `None` for a non-string.
pub fn str_opt(v: Option<&Value>, max: usize) -> Option<String> {
    v.and_then(Value::as_str).map(|s| s.chars().take(max).collect())
}

/// `s(v, max)` in history.ts: like [`str_opt`] but `""` for a non-string.
pub fn s(v: Option<&Value>, max: usize) -> String {
    str_opt(v, max).unwrap_or_default()
}

/// JavaScript truthiness of an optional JSON value.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `x ?? default` for a JSON field: absent and `null` take the default.
pub fn nullish_or(v: Option<&Value>, default: Value) -> Value {
    match v {
        None | Some(Value::Null) => default,
        Some(x) => x.clone(),
    }
}

/// `v === true`.
pub fn is_true(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Bool(true)))
}

/// `typeof v === 'number'` as a float.
pub fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| if x.is_number() { x.as_f64() } else { None })
}

/// `Number.isSafeInteger(v)`.
pub fn safe_int(v: Option<&Value>) -> Option<i64> {
    let f = num(v)?;
    (f.fract() == 0.0 && f.abs() <= 9_007_199_254_740_991.0).then_some(f as i64)
}

/// `Number(header)`: a missing header is `Number(null)` = 0, an empty one 0, junk NaN.
pub fn js_number(h: Option<&str>) -> f64 {
    match h {
        None => 0.0,
        Some(t) if t.trim().is_empty() => 0.0,
        Some(t) => t.trim().parse::<f64>().unwrap_or(f64::NAN),
    }
}

/// ECMAScript `ToInt32`, for `flags & MASK` (JavaScript's bitwise operators are 32-bit).
pub fn to_int32(f: f64) -> i32 {
    if !f.is_finite() {
        return 0;
    }
    (f.trunc().rem_euclid(4_294_967_296.0) as u32) as i32
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// ── dates ────────────────────────────────────────────────────────────────

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

/// `Date.parse` for the ISO 8601 / RFC 3339 forms Discord sends
/// (`2026-11-20T18:00:00.000Z`, `2019-04-02T10:11:12.123000+00:00`, a bare date).
/// A date-time with no offset is read as UTC (JavaScript would use local time; Discord always sends an offset).
pub fn parse_iso_ms(text: &str) -> Option<i64> {
    let b = text.as_bytes();
    let digits = |from: usize, to: usize| -> Option<i64> {
        let part = b.get(from..to)?;
        if part.iter().all(u8::is_ascii_digit) {
            std::str::from_utf8(part).ok()?.parse().ok()
        } else {
            None
        }
    };
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, mo, d) = (digits(0, 4)?, digits(5, 7)?, digits(8, 10)?);
    if !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) {
        return None;
    }
    let day_ms = days_from_civil(y, mo, d) * 86_400_000;
    if b.len() == 10 {
        return Some(day_ms);
    }
    if !matches!(b[10], b'T' | b't' | b' ') || b.len() < 16 || b[13] != b':' {
        return None;
    }
    let (hh, mm) = (digits(11, 13)?, digits(14, 16)?);
    let mut i = 16;
    let (mut ss, mut ms) = (0, 0);
    if b.get(i) == Some(&b':') {
        ss = digits(i + 1, i + 3)?;
        i += 3;
        if b.get(i) == Some(&b'.') {
            let start = i + 1;
            let mut end = start;
            while b.get(end).is_some_and(u8::is_ascii_digit) {
                end += 1;
            }
            if end == start {
                return None;
            }
            let mut frac = String::from_utf8_lossy(&b[start..end]).into_owned();
            frac.truncate(3);
            while frac.len() < 3 {
                frac.push('0');
            }
            ms = frac.parse().ok()?;
            i = end;
        }
    }
    if hh > 24 || mm > 59 || ss > 59 || (hh == 24 && (mm, ss, ms) != (0, 0, 0)) {
        return None;
    }
    let offset_min = match b.get(i) {
        None => 0,
        Some(b'Z') | Some(b'z') if i + 1 == b.len() => 0,
        Some(sign @ (b'+' | b'-')) => {
            let (oh, om) = if b.get(i + 3) == Some(&b':') && i + 6 == b.len() {
                (digits(i + 1, i + 3)?, digits(i + 4, i + 6)?)
            } else if i + 5 == b.len() {
                (digits(i + 1, i + 3)?, digits(i + 3, i + 5)?)
            } else {
                return None;
            };
            if oh > 23 || om > 59 {
                return None;
            }
            let v = oh * 60 + om;
            if *sign == b'-' {
                -v
            } else {
                v
            }
        }
        _ => return None,
    };
    Some(day_ms + ((hh * 60 + mm) * 60 + ss) * 1000 + ms - offset_min * 60_000)
}

/// `new Date(ms).toISOString()`.
pub fn iso_string(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let year = if (0..=9999).contains(&y) {
        format!("{y:04}")
    } else {
        format!("{}{:06}", if y < 0 { '-' } else { '+' }, y.abs())
    };
    format!("{year}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

// ── URI components ───────────────────────────────────────────────────────

/// `encodeURIComponent`.
pub fn encode_uri_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for &byte in text.as_bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// `decodeURIComponent`; `None` where JavaScript throws (a malformed escape or invalid UTF-8).
pub fn decode_uri_component(text: &str) -> Option<String> {
    let b = text.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `n.toLocaleString('en-US')` for a count.
pub fn thousands(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A random v4 UUID, lowercase (the shape `history.ts` checks refs against).
pub fn random_uuid() -> String {
    let mut b = [0u8; 16];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_round_trip_like_javascript() {
        assert_eq!(parse_iso_ms("2026-11-20T18:00:00.000Z"), Some(1_795_197_600_000));
        assert_eq!(iso_string(1_795_197_600_000), "2026-11-20T18:00:00.000Z");
        assert_eq!(parse_iso_ms("2019-04-02T10:11:12.123000+00:00"), parse_iso_ms("2019-04-02T10:11:12.123Z"));
        assert_eq!(parse_iso_ms("2019-04-02T10:11:12+02:00"), parse_iso_ms("2019-04-02T08:11:12Z"));
        assert_eq!(parse_iso_ms("1970-01-01"), Some(0));
        assert_eq!(iso_string(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_string(parse_iso_ms("2999-01-01T00:00:00Z").unwrap()), "2999-01-01T00:00:00.000Z");
        for bad in ["", "nope", "2026-13-01", "2026-02-30", "2026-11-20T25:00:00Z", "2026-11-20T10:00:00Zjunk", "2026-11-20T10:00:00.Z"] {
            assert_eq!(parse_iso_ms(bad), None, "{bad}");
        }
    }

    #[test]
    fn uri_components_match_javascript() {
        assert_eq!(encode_uri_component("\u{1F389}"), "%F0%9F%8E%89");
        assert_eq!(encode_uri_component("party_parrot:800000000000000040"), "party_parrot%3A800000000000000040");
        assert_eq!(decode_uri_component("a%20b%F0%9F%8E%89").as_deref(), Some("a b\u{1F389}"));
        assert_eq!(decode_uri_component("%zz"), None);
        assert_eq!(decode_uri_component("%FF"), None);
    }

    #[test]
    fn js_numbers_and_bit_ops() {
        assert_eq!(js_number(None), 0.0);
        assert_eq!(js_number(Some("2")), 2.0);
        assert!(js_number(Some("abc")).is_nan());
        assert_eq!(to_int32(4_294_967_296.0 + 5.0), 5);
        assert_eq!(to_int32(2_147_483_648.0), i32::MIN);
        assert_eq!(thousands(10_000), "10,000");
        assert_eq!(thousands(999), "999");
    }
}
