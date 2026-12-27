//! A forgiving reader for Valve's KeyValues text. Mods and HUDs ship files the
//! game accepts but a strict parser refuses, so nothing here is an error.

const MAX_DEPTH: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Text(String),
    Block(Vec<Entry>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    /// Lowercase.
    pub key: String,
    pub value: Value,
    /// A platform condition such as `[$WIN32]`, kept as written.
    pub condition: Option<String>,
}

impl Value {
    pub fn text(&self) -> Option<&str> {
        match self {
            Self::Text(text) => Some(text),
            Self::Block(_) => None,
        }
    }

    pub fn block(&self) -> &[Entry] {
        match self {
            Self::Text(_) => &[],
            Self::Block(entries) => entries,
        }
    }
}

/// The first value of a (lowercase) key.
pub fn get<'a>(entries: &'a [Entry], key: &str) -> Option<&'a Value> {
    entries.iter().find(|e| e.key == key).map(|e| &e.value)
}

pub fn get_text<'a>(entries: &'a [Entry], key: &str) -> Option<&'a str> {
    get(entries, key).and_then(Value::text)
}

/// Decodes UTF-8 or UTF-16 text; HUD language files are UTF-16.
pub fn decode(bytes: &[u8]) -> String {
    let wide = |big: bool| {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| {
                if big {
                    u16::from_be_bytes([c[0], c[1]])
                } else {
                    u16::from_le_bytes([c[0], c[1]])
                }
            })
            .collect();
        String::from_utf16_lossy(&units)
    };
    match bytes {
        [0xff, 0xfe, ..] => wide(false),
        [0xfe, 0xff, ..] => wide(true),
        [0xef, 0xbb, 0xbf, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

#[derive(Debug, PartialEq)]
enum Token {
    Text(String),
    Condition(String),
    Open,
    Close,
}

fn tokens(text: &str) -> Vec<Token> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            c if c.is_ascii_whitespace() || c == 0 => i += 1,
            b'/' if b.get(i + 1) == Some(&b'/') => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
            }
            b'{' => {
                out.push(Token::Open);
                i += 1;
            }
            b'}' => {
                out.push(Token::Close);
                i += 1;
            }
            b'"' => {
                let from = i + 1;
                let mut to = from;
                while to < b.len() && b[to] != b'"' {
                    to += if b[to] == b'\\' && b.get(to + 1) == Some(&b'"') {
                        2
                    } else {
                        1
                    };
                }
                let to = to.min(b.len());
                out.push(Token::Text(text[from..to].to_string()));
                i = to + 1;
            }
            b'[' if matches!(b.get(i + 1), Some(b'$' | b'!')) => {
                let from = i;
                while i < b.len() && b[i] != b']' && b[i] != b'\n' {
                    i += 1;
                }
                i = (i + 1).min(b.len());
                out.push(Token::Condition(text[from..i].trim().to_string()));
            }
            _ => {
                let from = i;
                while i < b.len()
                    && !b[i].is_ascii_whitespace()
                    && !matches!(b[i], b'{' | b'}' | b'"')
                {
                    i += 1;
                }
                out.push(Token::Text(text[from..i].to_string()));
            }
        }
    }
    out
}

pub fn parse(text: &str) -> Vec<Entry> {
    let mut tokens = tokens(text).into_iter().peekable();
    block(&mut tokens, 0)
}

fn block(tokens: &mut std::iter::Peekable<std::vec::IntoIter<Token>>, depth: usize) -> Vec<Entry> {
    let mut out = Vec::new();
    while let Some(token) = tokens.next() {
        let key = match token {
            Token::Close => return out,
            Token::Text(key) => key.to_lowercase(),
            Token::Open | Token::Condition(_) => continue,
        };
        let mut condition = None;
        if let Some(Token::Condition(_)) = tokens.peek() {
            if let Some(Token::Condition(c)) = tokens.next() {
                condition = Some(c);
            }
        }
        let value = match tokens.peek() {
            Some(Token::Open) if depth < MAX_DEPTH => {
                tokens.next();
                Value::Block(block(tokens, depth + 1))
            }
            Some(Token::Text(_)) => match tokens.next() {
                Some(Token::Text(text)) => Value::Text(text),
                _ => return out,
            },
            Some(_) => continue,
            None => break,
        };
        if let Some(Token::Condition(_)) = tokens.peek() {
            if let Some(Token::Condition(c)) = tokens.next() {
                condition = Some(c);
            }
        }
        out.push(Entry {
            key,
            value,
            condition,
        });
    }
    out
}

/// Every number in a value such as `[1 .5 0]`, `{255 128 0}` or `0.5`.
pub fn numbers(text: &str) -> Vec<f32> {
    text.split(|c: char| c.is_whitespace() || matches!(c, '[' | ']' | '{' | '}' | ',' | '"'))
        .filter_map(|part| part.parse::<f32>().ok())
        .filter(|n| n.is_finite())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_game_reads() {
        let entries = parse(
            "\"VertexLitGeneric\"\n{\n $BaseTexture models\\x // note\n\"$phong\" 1 [$WIN32]\nProxies { a { b 2 } }\n",
        );
        let body = entries[0].value.block();
        assert_eq!(entries[0].key, "vertexlitgeneric");
        assert_eq!(get_text(body, "$basetexture"), Some("models\\x"));
        assert_eq!(body[1].condition.as_deref(), Some("[$WIN32]"));
        assert_eq!(
            get(body, "proxies").unwrap().block()[0].value.block()[0].key,
            "b"
        );
    }

    #[test]
    fn survives_broken_text() {
        for text in [
            "{",
            "}",
            "\"a",
            "a {{{",
            "a [$",
            "\\\"",
            "a \"b\\",
            "é \"ü\\\"",
        ] {
            parse(text);
        }
        parse(&"a {".repeat(5000));
        assert_eq!(numbers("[1 .5 x] {2}"), vec![1.0, 0.5, 2.0]);
    }
}
