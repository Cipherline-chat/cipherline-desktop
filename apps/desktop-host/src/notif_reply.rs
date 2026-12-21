//! Toast-reply queue: port of `electron/notifications.ts` (pendingReplies).
//!
//! A reply typed into a toast while the page is reloading, or before its listener
//! is bound, used to be lost. Replies queue until the page calls `notifReplyReady`
//! (re-announced after every reload), then drain in order. Each is dropped if older
//! than 5 minutes when it would be delivered (sending it then would surprise the
//! user), and at most 20 are kept, oldest evicted first. A page that never
//! announces itself still gets them after a 3 s grace (`fallback`), never worse
//! than the old fire-and-forget send.

use std::collections::VecDeque;

pub const MAX_PENDING: usize = 20;
pub const TTL_MS: u64 = 5 * 60 * 1000;
pub const HANDSHAKE_GRACE_MS: u64 = 3000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub conv_id: String,
    pub text: String,
}

#[derive(Default)]
pub struct ReplyQueue {
    pending: VecDeque<(Reply, u64)>,
    ready: bool,
}

impl ReplyQueue {
    /// `queueReply`: returns what can be delivered now (all of it once the page is ready).
    pub fn push(&mut self, r: Reply, now_ms: u64) -> Vec<Reply> {
        self.pending.push_back((r, now_ms));
        while self.pending.len() > MAX_PENDING {
            self.pending.pop_front();
        }
        self.flush(now_ms)
    }
    /// `notif:reply-ready`: the page bound its listener.
    pub fn mark_ready(&mut self, now_ms: u64) -> Vec<Reply> {
        self.ready = true;
        self.flush(now_ms)
    }
    /// `markRendererReplyListenerLost`: a (re)load started.
    pub fn mark_lost(&mut self) {
        self.ready = false;
    }
    /// The grace timer fired: deliver without a handshake (best effort).
    pub fn fallback(&mut self, now_ms: u64) -> Vec<Reply> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        self.ready = true;
        self.flush(now_ms)
    }
    pub fn pending(&self) -> usize {
        self.pending.len()
    }
    pub fn is_ready(&self) -> bool {
        self.ready
    }
    fn flush(&mut self, now_ms: u64) -> Vec<Reply> {
        if !self.ready {
            return Vec::new();
        }
        self.pending.drain(..).filter(|(_, at)| now_ms.saturating_sub(*at) <= TTL_MS).map(|(r, _)| r).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn r(c: &str) -> Reply {
        Reply { conv_id: c.into(), text: format!("hi {c}") }
    }

    #[test]
    fn queues_until_ready_then_drains_in_order() {
        let mut q = ReplyQueue::default();
        assert!(q.push(r("a"), 0).is_empty());
        assert!(q.push(r("b"), 10).is_empty());
        assert_eq!(q.pending(), 2);
        assert_eq!(q.mark_ready(20), vec![r("a"), r("b")]);
        assert_eq!(q.pending(), 0);
        assert_eq!(q.push(r("c"), 30), vec![r("c")], "ready: immediate");
        q.mark_lost();
        assert!(q.push(r("d"), 40).is_empty(), "reload: queued again");
        assert_eq!(q.mark_ready(50), vec![r("d")]);
    }

    #[test]
    fn ttl_cap_and_fallback() {
        let mut q = ReplyQueue::default();
        q.push(r("old"), 0);
        q.push(r("new"), TTL_MS);
        assert_eq!(q.mark_ready(TTL_MS + 1), vec![r("new")], "older than 5 min dropped");
        let mut q = ReplyQueue::default();
        for i in 0..25 {
            q.push(r(&i.to_string()), 0);
        }
        assert_eq!(q.pending(), MAX_PENDING);
        assert_eq!(q.fallback(1).first(), Some(&r("5")), "oldest evicted first");
        let mut q = ReplyQueue::default();
        assert!(q.fallback(0).is_empty());
        assert!(!q.is_ready(), "nothing pending: fallback does not assume a listener");
    }
}
