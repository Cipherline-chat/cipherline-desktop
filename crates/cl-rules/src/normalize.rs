//! Text normalisation shared by every matcher. The spec is in `docs/plans/mod-phase3-engine.md` section "Normalisation".
//!
//! Per source character (so a folded byte can always be mapped back to the original text for underlining):
//! 1. drop hidden characters (zero-width, bidi controls, soft hyphen, variation selectors, tag characters, C0/C1 controls);
//! 2. NFKC-compatibility fold (fullwidth, ligatures, circled letters...), then strip combining marks (diacritics);
//! 3. lowercase, `ß` -> `ss`;
//! 4. map a small table of confusable look-alikes (Cyrillic / Greek) to Latin;
//! 5. optionally the leetspeak fold (`0 1 3 4 5 7 @ $ !` -> `o i e a s t a s i`);
//! 6. every whitespace run becomes ONE space.
//!
//! This is deliberately NOT the full UTS #39 skeleton: that table is large and its "confusable" relation is not
//! transitive-safe for word matching. The small table covers the look-alikes that are actually used for evasion.

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

/// A folded string plus, for each folded char, the UTF-16 range of the source it came from.
#[derive(Debug, Clone, Default)]
pub struct Folded {
    pub s: String,
    /// Byte offset in `s` where each folded char starts (ascending).
    char_bytes: Vec<u32>,
    /// UTF-16 offset (start, end) in the source for each folded char.
    src: Vec<(u32, u32)>,
}

impl Folded {
    /// Byte offset of each char (ascending).
    pub fn char_starts(&self) -> &[u32] {
        &self.char_bytes
    }

    /// Source UTF-16 range for a byte range of `s`. Always within the source length.
    pub fn source_span(&self, start: usize, end: usize) -> (u32, u32) {
        if self.src.is_empty() || start >= end {
            return (0, 0);
        }
        let first = match self.char_bytes.binary_search(&(start as u32)) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        };
        let last = match self.char_bytes.binary_search(&((end - 1) as u32)) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        };
        let a = self.src[first.min(self.src.len() - 1)].0;
        let b = self.src[last.min(self.src.len() - 1)].1;
        (a, b.max(a))
    }
}

/// A folded text rewritten for the "evasion" matching of keyword rules that carry `params.norm`: the same folded characters,
/// but runs of one letter collapsed to a single char (`counts` keeps how long each run was) and, for the spaced form,
/// chains of single letters joined into one word (`chain` marks the chars that came from such a chain).
#[derive(Debug, Clone, Default)]
pub struct Rewritten {
    pub f: Folded,
    /// Length of the run each char of `f` stands for (1 when nothing was collapsed).
    pub counts: Vec<u32>,
    /// True for a char that came out of a joined chain of single letters.
    pub chain: Vec<bool>,
}

/// A chain is at least this many single letters: the shortest listed word the spaced form will match is 4 letters.
pub const MIN_CHAIN: usize = 4;
/// At most this many separator characters between two letters of a chain ("a . b" is 3).
const MAX_SEP: usize = 3;

impl Folded {
    fn chars_vec(&self) -> Vec<char> {
        self.s.chars().collect()
    }

    /// Collapse runs of the same char into one. A space run is already one space after folding.
    pub fn collapse_runs(&self) -> Rewritten {
        let chars = self.chars_vec();
        self.rewrite(&chars, &vec![false; chars.len()])
    }

    /// Join chains of single letters separated by spaces / punctuation ("s l u r", "s.l.u.r", "s - l - u - r") into one word,
    /// then collapse runs. Only chains of at least `MIN_CHAIN` letters are joined.
    pub fn join_spaced_and_collapse(&self) -> Rewritten {
        let chars = self.chars_vec();
        let n = chars.len();
        // Tokens: maximal runs of word chars. A "single" token is exactly one alphanumeric char.
        let mut keep = vec![true; n]; // false = a separator removed inside a chain
        let mut chain = vec![false; n];
        let mut i = 0;
        while i < n {
            if !(is_word_char(chars[i]) && chars[i] != '_') || (i > 0 && is_word_char(chars[i - 1])) || (i + 1 < n && is_word_char(chars[i + 1])) {
                i += 1;
                continue;
            }
            // chars[i] is a single-letter token; extend the chain.
            let mut letters = vec![i];
            let mut j = i + 1;
            loop {
                let mut k = j;
                while k < n && !is_word_char(chars[k]) {
                    k += 1;
                }
                let sep = k - j;
                if sep == 0 || sep > MAX_SEP || k >= n {
                    break;
                }
                if chars[k] == '_' || (k + 1 < n && is_word_char(chars[k + 1])) {
                    break; // the next token is longer than one char
                }
                letters.push(k);
                j = k + 1;
            }
            if letters.len() >= MIN_CHAIN {
                let (first, last) = (letters[0], *letters.last().unwrap());
                for x in first..=last {
                    chain[x] = true;
                    keep[x] = false;
                }
                for &x in &letters {
                    keep[x] = true;
                }
            }
            i = j.max(i + 1);
        }
        let mut idx = Vec::new();
        for x in 0..n {
            if keep[x] {
                idx.push(x);
            }
        }
        let kept: Vec<char> = idx.iter().map(|&x| chars[x]).collect();
        let flags: Vec<bool> = idx.iter().map(|&x| chain[x]).collect();
        self.rewrite_from(&idx, &kept, &flags)
    }

    fn rewrite(&self, chars: &[char], flags: &[bool]) -> Rewritten {
        let idx: Vec<usize> = (0..chars.len()).collect();
        self.rewrite_from(&idx, chars, flags)
    }

    /// `idx[k]` is the index (in `self`) of kept char `k`; collapse runs of equal chars that are adjacent in the kept sequence.
    fn rewrite_from(&self, idx: &[usize], chars: &[char], flags: &[bool]) -> Rewritten {
        let mut out = Rewritten::default();
        let mut k = 0;
        while k < chars.len() {
            let c = chars[k];
            let mut e = k + 1;
            let mut flag = flags[k];
            while e < chars.len() && chars[e] == c {
                flag |= flags[e];
                e += 1;
            }
            let start = self.src[idx[k]].0;
            let end = self.src[idx[e - 1]].1;
            out.f.char_bytes.push(out.f.s.len() as u32);
            out.f.src.push((start, end));
            out.f.s.push(c);
            out.counts.push((e - k) as u32);
            out.chain.push(flag);
            k = e;
        }
        out
    }
}

/// Collapse runs of the same char in a pattern. Returns the collapsed string and the run lengths.
pub fn collapse_pattern(p: &str) -> (String, Vec<u32>) {
    let mut s = String::new();
    let mut counts: Vec<u32> = Vec::new();
    let mut prev: Option<char> = None;
    for c in p.chars() {
        if prev == Some(c) {
            *counts.last_mut().unwrap() += 1;
        } else {
            s.push(c);
            counts.push(1);
            prev = Some(c);
        }
    }
    (s, counts)
}

pub fn is_hidden(c: char) -> bool {
    let u = c as u32;
    matches!(u,
        0x00..=0x08 | 0x0B..=0x0C | 0x0E..=0x1F | 0x7F..=0x9F
        | 0x00AD | 0x034F | 0x061C | 0x115F | 0x1160 | 0x17B4 | 0x17B5 | 0x180B..=0x180F
        | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x206F | 0x3164 | 0xFE00..=0xFE0F
        | 0xFEFF | 0xFFA0 | 0xFFF9..=0xFFFB | 0xE0000..=0xE007F | 0xE0100..=0xE01EF)
}

fn confusable(c: char) -> Option<char> {
    Some(match c {
        // Cyrillic lowercase look-alikes
        'а' => 'a', 'в' => 'b', 'е' => 'e', 'ё' => 'e', 'к' => 'k', 'м' => 'm', 'н' => 'h', 'о' => 'o', 'р' => 'p',
        'с' => 'c', 'т' => 't', 'у' => 'y', 'х' => 'x', 'і' => 'i', 'ї' => 'i', 'ј' => 'j', 'ѕ' => 's', 'ԁ' => 'd',
        'ӏ' => 'l', 'ԛ' => 'q', 'ԝ' => 'w', 'һ' => 'h', 'ү' => 'y',
        // Greek lowercase look-alikes
        'α' => 'a', 'β' => 'b', 'ε' => 'e', 'ι' => 'i', 'κ' => 'k', 'ν' => 'v', 'ο' => 'o', 'ρ' => 'p', 'τ' => 't',
        'υ' => 'u', 'χ' => 'x', 'γ' => 'y', 'ω' => 'w', 'η' => 'n',
        // dotless i, long s, Latin small letter script a, o with stroke is left alone on purpose
        'ı' => 'i', 'ſ' => 's',
        _ => return None,
    })
}

fn leet(c: char) -> char {
    match c {
        '0' => 'o',
        '1' => 'i',
        '3' => 'e',
        '4' => 'a',
        '5' => 's',
        '7' => 't',
        '@' => 'a',
        '$' => 's',
        '!' => 'i',
        '|' => 'i',
        _ => c,
    }
}

/// Fold `text`. `leet_fold` additionally applies the leetspeak table.
pub fn fold(text: &str, leet_fold: bool) -> Folded {
    let mut out = Folded {
        s: String::with_capacity(text.len()),
        char_bytes: Vec::with_capacity(text.len()),
        src: Vec::with_capacity(text.len()),
    };
    let mut pos16: u32 = 0;
    let mut last_space = true; // collapses leading whitespace too
    for c in text.chars() {
        let start16 = pos16;
        pos16 += c.len_utf16() as u32;
        let end16 = pos16;
        if is_hidden(c) {
            continue;
        }
        if c.is_whitespace() {
            if !last_space {
                out.char_bytes.push(out.s.len() as u32);
                out.src.push((start16, end16));
                out.s.push(' ');
                last_space = true;
            } else if let Some(last) = out.src.last_mut() {
                // extend the span of the collapsed space
                if out.s.ends_with(' ') {
                    last.1 = end16;
                }
            }
            continue;
        }
        let mut emitted = false;
        let push = |ch: char, out: &mut Folded| {
            out.char_bytes.push(out.s.len() as u32);
            out.src.push((start16, end16));
            out.s.push(ch);
        };
        // ASCII fast path.
        if c.is_ascii() {
            let l = c.to_ascii_lowercase();
            push(if leet_fold { leet(l) } else { l }, &mut out);
            last_space = false;
            continue;
        }
        for k in std::iter::once(c).nfkc() {
            for d in std::iter::once(k).nfd() {
                if is_combining_mark(d) {
                    continue;
                }
                for l in d.to_lowercase() {
                    if l == 'ß' {
                        push('s', &mut out);
                        push('s', &mut out);
                        emitted = true;
                        continue;
                    }
                    let l = confusable(l).unwrap_or(l);
                    // a fold result may itself be whitespace (e.g. NBSP-like compat chars) or hidden
                    if is_hidden(l) {
                        continue;
                    }
                    if l.is_whitespace() {
                        if !last_space {
                            push(' ', &mut out);
                            last_space = true;
                            emitted = true;
                        }
                        continue;
                    }
                    push(if leet_fold { leet(l) } else { l }, &mut out);
                    last_space = false;
                    emitted = true;
                }
            }
        }
        let _ = emitted;
    }
    // trailing space
    if out.s.ends_with(' ') {
        out.s.pop();
        out.char_bytes.pop();
        out.src.pop();
    }
    out
}

/// A word character for whole-word matching on FOLDED text.
#[inline]
pub fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Fold a single list entry / pattern with the same pipeline (no span map needed).
pub fn fold_plain(text: &str, leet_fold: bool) -> String {
    fold(text, leet_fold).s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_case_diacritics_fullwidth() {
        assert_eq!(fold("HÉLLO", false).s, "hello");
        assert_eq!(fold("ｓｐａｍ", false).s, "spam");
        assert_eq!(fold("Straße", false).s, "strasse");
        assert_eq!(fold("ﬁsh", false).s, "fish");
    }

    #[test]
    fn strips_hidden_and_collapses_space() {
        assert_eq!(fold("s\u{200B}p\u{00AD}am", false).s, "spam");
        assert_eq!(fold("  a \t\n b  ", false).s, "a b");
        assert_eq!(fold("a\u{E0041}b", false).s, "ab");
    }

    #[test]
    fn confusables_and_leet() {
        assert_eq!(fold("sсаm", false).s, "scam"); // Cyrillic с, а -> latin
        assert_eq!(fold("sc4m", true).s, "scam");
        assert_eq!(fold("sc4m", false).s, "sc4m");
        assert_eq!(fold("d1sc0rd", true).s, "discord");
    }

    #[test]
    fn spans_map_back_to_utf16() {
        // "😀 bad" : emoji is 2 UTF-16 units
        let f = fold("😀 bad", false);
        let i = f.s.find("bad").unwrap();
        let (a, b) = f.source_span(i, i + 3);
        assert_eq!((a, b), (3, 6));
    }
}
