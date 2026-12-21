//! Tiny UTC date helpers (no chrono): epoch seconds ↔ `YYYY-MM-DDTHH:MM:SSZ`, the form the embed
//! schema (`published_at`) takes.

use super::text::re;

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// `1666809958` → `2022-10-26T18:45:58Z`.
pub fn iso_from_epoch(secs: i64) -> String {
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// An RFC 3339 / ISO 8601 timestamp (`…Z` or `…±HH:MM`, optional fraction) → epoch seconds.
pub fn epoch_from_iso(s: &str) -> Option<i64> {
    let m = re!(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$").captures(s.trim())?;
    let n = |i: usize| m[i].parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(1)?, n(2)?, n(3)?, n(4)?, n(5)?, n(6)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let off = match &m[7] {
        "Z" => 0,
        o => {
            let sign = if o.starts_with('-') { -1 } else { 1 };
            sign * (o[1..3].parse::<i64>().ok()? * 3600 + o[4..6].parse::<i64>().ok()? * 60)
        }
    };
    Some(days_from_civil(y, mo, d) * 86400 + h * 3600 + mi * 60 + se - off)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_known_dates() {
        assert_eq!(iso_from_epoch(1666809958), "2022-10-26T18:45:58Z");
        assert_eq!(iso_from_epoch(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_from_epoch(1564234358), "2019-07-27T13:32:38Z");
        assert_eq!(epoch_from_iso("2022-10-26T18:45:58.000Z"), Some(1666809958));
        assert_eq!(epoch_from_iso("2022-10-26T20:45:58+02:00"), Some(1666809958));
        assert_eq!(epoch_from_iso("2022-13-26T18:45:58Z"), None);
        assert_eq!(epoch_from_iso("yesterday"), None);
        assert_eq!(iso_from_epoch(epoch_from_iso("2000-02-29T12:00:00Z").unwrap()), "2000-02-29T12:00:00Z");
    }
}
