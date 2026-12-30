// Whole identifier occurrences for jsBindingSites, with their enclosing
// parameter list. Keep offsets in JS code units even across astral characters.
use napi_derive::napi;
use std::collections::HashMap;

#[napi]
pub struct JsBindingIndex {
    words: HashMap<String, Vec<i32>>,
}

#[napi]
impl JsBindingIndex {
    #[napi(constructor)]
    pub fn new(code: String) -> Self {
        let mut words = HashMap::<String, Vec<i32>>::new();
        // Like enclosingOpenParen, match brackets by depth even in broken code.
        // A semicolon hides the current opener until that level closes.
        let mut stack = Vec::new();
        let mut at = 0i32;
        let mut chars = code.char_indices().peekable();
        while let Some((start, c)) = chars.next() {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '$') {
                let end = loop {
                    match chars.peek() {
                        Some((_, ch)) if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '$') => {
                            chars.next();
                        }
                        Some((end, _)) => break *end,
                        None => break code.len(),
                    }
                };
                let prefix = &code[..start];
                if !prefix.ends_with('.') || prefix.ends_with("...") {
                    let open = stack
                        .last()
                        .copied()
                        .filter(|&p| at - p <= 2000)
                        .unwrap_or(-1);
                    let word = &code[start..end];
                    if let Some(hits) = words.get_mut(word) {
                        hits.extend([at, open]);
                    } else {
                        words.insert(word.to_owned(), vec![at, open]);
                    }
                }
                at += (end - start) as i32;
                continue;
            }
            match c {
                '(' => stack.push(at),
                '[' | '{' => stack.push(-1),
                ')' | ']' | '}' => {
                    stack.pop();
                }
                ';' => {
                    if let Some(last) = stack.last_mut() {
                        *last = -1;
                    }
                }
                _ => {}
            }
            at += c.len_utf16() as i32;
        }
        Self { words }
    }

    #[napi]
    pub fn occurrences(&self, name: String) -> Vec<i32> {
        self.words.get(&name).cloned().unwrap_or_default()
    }
}

// Statement boundaries for Python binding resolution on already stripped text.
// Delimiters in quoted strings do not extend a statement to the next line.
#[napi]
pub fn python_statement_starts(code: String) -> Vec<bool> {
    let mut depth = 0usize;
    let mut continued = false;
    let mut starts = Vec::new();
    for line in code.split('\n') {
        starts.push(depth == 0 && !continued);
        let mut quote = None;
        let mut bytes = line.bytes();
        while let Some(c) = bytes.next() {
            if let Some(q) = quote {
                if c == b'\\' {
                    bytes.next();
                } else if c == q {
                    quote = None;
                }
                continue;
            }
            match c {
                b'"' | b'\'' => quote = Some(c),
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        // ECMAScript whitespace includes BOM and excludes NEXT LINE.
        continued = line
            .trim_end_matches(|c: char| c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace()))
            .ends_with('\\');
    }
    starts
}
