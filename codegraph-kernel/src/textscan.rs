//! The resolver's blanking of Python comments and docstrings
//! (`stripPython` in src/resolution/strip-comments.ts), native. It keeps every
//! offset: a blanked character becomes one space per UTF-16 code unit, so the
//! result is the string the TS function returns, which
//! `__tests__/kernel-strip-text.test.ts` pins. Everything the scanner looks
//! for is ASCII, so byte positions always land on character boundaries.
//!
//! The JS/TS strippers were ported and measured too, and stay in TS: copying
//! the text in and out cost what the scan saved.

/// `region` as spaces, one per UTF-16 code unit; its newlines stay.
fn push_blank(out: &mut Vec<u8>, region: &[u8]) {
    for &b in region {
        match b {
            b'\n' => out.push(b'\n'),
            0x80..=0xBF => {} // the rest of a character already counted
            0xF0..=0xFF => out.extend_from_slice(b"  "),
            _ => out.push(b' '),
        }
    }
}

/// A source with ranges blanked, in order; the text between is copied by the slice.
struct Blanked<'a> {
    src: &'a [u8],
    out: Vec<u8>,
    copied: usize,
}

impl<'a> Blanked<'a> {
    fn new(src: &'a [u8]) -> Self {
        Blanked { src, out: Vec::with_capacity(src.len()), copied: 0 }
    }
    fn blank(&mut self, start: usize, end: usize) {
        if end <= start {
            return;
        }
        self.out.extend_from_slice(&self.src[self.copied..start]);
        push_blank(&mut self.out, &self.src[start..end]);
        self.copied = end;
    }
    fn finish(mut self) -> Vec<u8> {
        self.out.extend_from_slice(&self.src[self.copied..]);
        self.out
    }
}

fn line_end(src: &[u8], from: usize) -> usize {
    src[from..].iter().position(|&b| b == b'\n').map_or(src.len(), |p| from + p)
}

/// Past the string whose opening quote is at `open`: its closing quote, or the end of its line.
fn string_end(src: &[u8], open: usize) -> usize {
    let n = src.len();
    let quote = src[open];
    let mut i = open + 1;
    while i < n && src[i] != quote {
        if src[i] == b'\\' && i + 1 < n {
            i += 2;
            continue;
        }
        if src[i] == b'\n' {
            return i;
        }
        i += 1;
    }
    (i + 1).min(n)
}

/// TS `stripPython`: `#` comments and triple-quoted strings.
pub fn strip_python(src: &[u8]) -> Vec<u8> {
    let n = src.len();
    let mut out = Blanked::new(src);
    let mut i = 0;
    while i < n {
        let c = src[i];
        if c == b'"' || c == b'\'' {
            if src.get(i + 1) == Some(&c) && src.get(i + 2) == Some(&c) {
                let start = i;
                i += 3;
                while i < n {
                    if src[i] == b'\\' && i + 1 < n {
                        i += 2;
                    } else if src[i] == c && src.get(i + 1) == Some(&c) && src.get(i + 2) == Some(&c) {
                        i += 3;
                        break;
                    } else {
                        i += 1;
                    }
                }
                out.blank(start, i);
            } else {
                i = string_end(src, i);
            }
        } else if c == b'#' {
            let end = line_end(src, i);
            out.blank(i, end);
            i = end;
        } else {
            i += 1;
        }
    }
    out.finish()
}
