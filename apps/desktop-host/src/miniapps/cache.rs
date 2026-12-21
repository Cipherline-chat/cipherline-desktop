//! Contract 3.4: the on-device cache budget. Pure bookkeeping (no I/O): the host feeds it what is on disk and applies
//! the eviction list it returns. One budget (default 200 MB, member-adjustable 50 MB-2 GB) covers bundles and shelf files.
//! Eviction: anything unused for 30 days, then least recently used first while over budget; a bundle in use never goes.
pub const DEFAULT_BUDGET: u64 = 200 * 1024 * 1024;
pub const MIN_BUDGET: u64 = 50 * 1024 * 1024;
pub const MAX_BUDGET: u64 = 2 * 1024 * 1024 * 1024;
pub const STALE_AFTER_MS: i64 = 30 * 24 * 3600 * 1000;

pub fn clamp_budget(b: u64) -> u64 {
    b.clamp(MIN_BUDGET, MAX_BUDGET)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// bundle hash, or `files/<install_id>`
    pub id: String,
    pub bytes: u64,
    pub last_used_ms: i64,
    pub in_use: bool,
}

/// Ids to delete, in order.
pub fn evict(entries: &[Entry], budget: u64, now_ms: i64) -> Vec<String> {
    let budget = clamp_budget(budget);
    let mut out: Vec<String> = Vec::new();
    let mut total: u64 = entries.iter().map(|e| e.bytes).sum();
    for e in entries.iter().filter(|e| !e.in_use && now_ms - e.last_used_ms > STALE_AFTER_MS) {
        out.push(e.id.clone());
        total -= e.bytes;
    }
    let mut rest: Vec<&Entry> = entries.iter().filter(|e| !e.in_use && !out.contains(&e.id)).collect();
    rest.sort_by_key(|e| e.last_used_ms);
    for e in rest {
        if total <= budget {
            break;
        }
        out.push(e.id.clone());
        total -= e.bytes;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    const MB: u64 = 1024 * 1024;
    const DAY: i64 = 24 * 3600 * 1000;
    fn e(id: &str, mb: u64, age_days: i64, in_use: bool) -> Entry {
        Entry { id: id.into(), bytes: mb * MB, last_used_ms: 100 * DAY - age_days * DAY, in_use }
    }

    #[test]
    fn stale_goes_first_then_lru_until_under_budget_and_in_use_stays() {
        let es = [e("old", 10, 31, false), e("a", 100, 5, false), e("b", 100, 2, false), e("busy", 100, 90, true), e("c", 50, 1, false)];
        // total 360 MB, budget 200: stale "old" (-10) then LRU a (-100) -> 250, then b (-100) -> 150
        assert_eq!(evict(&es, 200 * MB, 100 * DAY), vec!["old", "a", "b"]);
        assert!(!evict(&es, 200 * MB, 100 * DAY).contains(&"busy".to_string()));
    }

    #[test]
    fn nothing_when_under_budget_and_budget_is_clamped() {
        assert!(evict(&[e("a", 10, 1, false)], DEFAULT_BUDGET, 100 * DAY).is_empty());
        assert_eq!(clamp_budget(1), MIN_BUDGET);
        assert_eq!(clamp_budget(u64::MAX), MAX_BUDGET);
    }
}
