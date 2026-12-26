//! Searching on the server: the search field's text (`from:anna`, `to:x`,
//! `subject:x`, `is:unread`, `is:starred`, `larger:5M`, `smaller:100K`,
//! quoted phrases and words, `{from:anna from:ben}` for any of several, and
//! a `-` before any of them for mail without it) as IMAP search keys, all
//! of which must match. Gmail gets the whole text as `X-GM-RAW`, which knows
//! its own operators (the braces are Gmail's).
//!
//! Non-ASCII words go as UTF-8: quoted after `ENABLE UTF8=ACCEPT` (then
//! without a CHARSET, as RFC 6855 wants), else as literals with `CHARSET
//! UTF-8`; ASCII-only searches name no charset, so servers that know only
//! US-ASCII can still search them.

use super::proto::Command;

/// One thing a message must match.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Term {
    From(String),
    To(String),
    Subject(String),
    /// Anywhere in the header or body.
    Text(String),
    /// More than this many bytes.
    Larger(u64),
    /// Fewer than this many bytes.
    Smaller(u64),
    Unseen,
    Seen,
    Flagged,
    /// Any of these (two or more).
    Any(Vec<Term>),
    /// Not this (`-from:anna`, `-{a b}`).
    Not(Box<Term>),
}

impl Term {
    fn is_ascii(&self) -> bool {
        match self {
            Term::From(s) | Term::To(s) | Term::Subject(s) | Term::Text(s) => s.is_ascii(),
            Term::Larger(_) | Term::Smaller(_) | Term::Unseen | Term::Seen | Term::Flagged => true,
            Term::Any(terms) => terms.iter().all(Term::is_ascii),
            Term::Not(term) => term.is_ascii(),
        }
    }

    /// Adds the term as a search key, after a space.
    fn key(&self, command: Command) -> Command {
        match self {
            Term::From(s) => command.text(" FROM ").string(s.clone()),
            Term::To(s) => command.text(" TO ").string(s.clone()),
            Term::Subject(s) => command.text(" SUBJECT ").string(s.clone()),
            Term::Text(s) => command.text(" TEXT ").string(s.clone()),
            Term::Larger(n) => command.text(format!(" LARGER {n}")),
            Term::Smaller(n) => command.text(format!(" SMALLER {n}")),
            Term::Unseen => command.text(" UNSEEN"),
            Term::Seen => command.text(" SEEN"),
            Term::Flagged => command.text(" FLAGGED"),
            Term::Not(term) => term.key(command.text(" NOT")),
            // OR takes two keys: `OR a OR b c`.
            Term::Any(terms) => {
                let last = terms.len().saturating_sub(1);
                terms
                    .iter()
                    .enumerate()
                    .fold(command, |command, (i, term)| {
                        let command = if i < last {
                            command.text(" OR")
                        } else {
                            command
                        };
                        term.key(command)
                    })
            }
        }
    }
}

/// What a list searches for.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Query {
    pub terms: Vec<Term>,
    /// Gmail: the text as it was typed.
    pub gmail: Option<String>,
}

impl Query {
    /// The query for the search field's `text` (none: everything).
    pub fn new(text: Option<&str>, gmail: bool) -> Self {
        let text = text.map(str::trim).filter(|text| !text.is_empty());
        match text {
            Some(text) if gmail => Self {
                terms: Vec::new(),
                gmail: Some(text.to_string()),
            },
            Some(text) => Self {
                terms: parse(text),
                gmail: None,
            },
            None => Self::default(),
        }
    }

    fn is_ascii(&self) -> bool {
        self.gmail.as_deref().is_none_or(str::is_ascii) && self.terms.iter().all(Term::is_ascii)
    }

    /// The search keys after `keys` (atoms such as `UNDELETED FLAGGED`).
    fn keys(&self, command: Command, keys: &str) -> Command {
        let mut command = command.text(keys);
        if let Some(raw) = &self.gmail {
            return command.text(" X-GM-RAW ").string(raw.clone());
        }
        for term in &self.terms {
            command = term.key(command);
        }
        command
    }

    /// `UID SEARCH` for this query and `keys` (never empty: e.g. `UNDELETED`).
    /// `utf8`: UTF8=ACCEPT is on.
    pub fn search(&self, keys: &str, utf8: bool) -> Command {
        let start = if self.is_ascii() || utf8 {
            "UID SEARCH "
        } else {
            "UID SEARCH CHARSET UTF-8 "
        };
        self.keys(Command::new(start), keys)
    }

    /// `UID SORT` by arrival (INTERNALDATE), newest first if `reverse`.
    pub fn sort(&self, keys: &str, reverse: bool) -> Command {
        let order = if reverse {
            "(REVERSE ARRIVAL)"
        } else {
            "(ARRIVAL)"
        };
        let charset = if self.is_ascii() { "US-ASCII" } else { "UTF-8" };
        self.keys(Command::new(format!("UID SORT {order} {charset} ")), keys)
    }
}

type Chars<'a> = std::iter::Peekable<std::str::Chars<'a>>;

/// The search field's text as terms.
pub fn parse(text: &str) -> Vec<Term> {
    terms(&mut text.chars().peekable(), false).0
}

/// The terms up to the end or, in a group, to its `}`; and whether it had one.
fn terms(chars: &mut Chars<'_>, group: bool) -> (Vec<Term>, bool) {
    let mut found = Vec::new();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
            continue;
        }
        if group && c == '}' {
            chars.next();
            return (found, true);
        }
        let mut after = chars.clone();
        let negated = c == '-' && {
            after.next();
            matches!(after.peek(), Some('"' | '{'))
        };
        let wanted = |term: Term| {
            if negated {
                Term::Not(Box::new(term))
            } else {
                term
            }
        };
        match after.peek() {
            Some('"') => {
                after.next();
                let phrase = quoted(&mut after);
                *chars = after;
                if !phrase.trim().is_empty() {
                    found.push(wanted(Term::Text(phrase)));
                }
                continue;
            }
            Some('{') if !group => {
                after.next();
                // Without its end it's a word like any other.
                if let (mut any, true) = terms(&mut after, true) {
                    *chars = after;
                    if any.len() > 1 {
                        found.push(wanted(Term::Any(any)));
                    } else {
                        found.extend(any.pop().map(wanted));
                    }
                    continue;
                }
            }
            _ => {}
        }
        let mut word = String::new();
        while let Some(&c) = chars.peek() {
            if c.is_whitespace() || (group && c == '}') {
                break;
            }
            chars.next();
            if c == '"' && word.ends_with(':') {
                word.push_str(&quoted(chars));
                break;
            }
            word.push(c);
        }
        if let Some(term) = term(&word) {
            found.push(term);
        }
    }
    (found, false)
}

/// What's in the quotes that just opened.
fn quoted(chars: &mut Chars<'_>) -> String {
    let mut out = String::new();
    for c in chars.by_ref() {
        if c == '"' {
            break;
        }
        out.push(c);
    }
    out
}

fn term(word: &str) -> Option<Term> {
    if let Some(negated) = word.strip_prefix('-') {
        return positive(negated).map(|term| Term::Not(Box::new(term)));
    }
    positive(word)
}

/// A word without its `-`, if it says anything.
fn positive(word: &str) -> Option<Term> {
    if word.trim().is_empty() {
        return None;
    }
    let Some((key, value)) = word.split_once(':') else {
        return Some(Term::Text(word.to_string()));
    };
    let size = || bytes(value);
    let value = value.to_string();
    let known = match key.to_ascii_lowercase().as_str() {
        "from" => Term::From(value),
        "to" => Term::To(value),
        "subject" => Term::Subject(value),
        "larger" => match size() {
            Some(n) => Term::Larger(n),
            None => return Some(Term::Text(word.to_string())),
        },
        "smaller" => match size() {
            Some(n) => Term::Smaller(n),
            None => return Some(Term::Text(word.to_string())),
        },
        "is" => match value.to_ascii_lowercase().as_str() {
            "unread" => Term::Unseen,
            "read" => Term::Seen,
            "starred" | "flagged" => Term::Flagged,
            _ => return Some(Term::Text(word.to_string())),
        },
        _ => return Some(Term::Text(word.to_string())),
    };
    match &known {
        Term::From(v) | Term::To(v) | Term::Subject(v) if v.trim().is_empty() => None,
        _ => Some(known),
    }
}

/// A size: bytes, or with K or M (KB, MB; 1024-based) after the number.
fn bytes(text: &str) -> Option<u64> {
    let upper = text.trim().to_ascii_uppercase();
    let number = upper.strip_suffix('B').unwrap_or(&upper);
    let (digits, factor) = match number.as_bytes().last() {
        Some(b'K') => (&number[..number.len() - 1], 1024),
        Some(b'M') => (&number[..number.len() - 1], 1024 * 1024),
        _ => (number, 1),
    };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse::<u64>().ok()?.checked_mul(factor)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_search_field() {
        assert_eq!(
            parse(
                "from:anna \"lunch plans\" is:unread Subject:\"Q3 report\" to: rest is:STARRED x:y"
            ),
            vec![
                Term::From("anna".into()),
                Term::Text("lunch plans".into()),
                Term::Unseen,
                Term::Subject("Q3 report".into()),
                Term::Text("rest".into()),
                Term::Flagged,
                Term::Text("x:y".into()),
            ]
        );
        assert!(parse("   ").is_empty());
        assert_eq!(
            parse("\"unclosed phrase"),
            vec![Term::Text("unclosed phrase".into())]
        );
    }

    #[test]
    fn writes_search_keys() {
        let query = Query::new(Some("from:anna is:starred invoice"), false);
        assert_eq!(
            query.search("UNDELETED", false).render(false),
            "UID SEARCH UNDELETED FROM \"anna\" FLAGGED TEXT \"invoice\""
        );
        let query = Query::new(Some("Grüße from:\"Anna Berger\""), false);
        assert_eq!(
            query.search("UNDELETED", false).render(false),
            "UID SEARCH CHARSET UTF-8 UNDELETED TEXT {7} FROM \"Anna Berger\""
        );
        // After ENABLE UTF8=ACCEPT: quoted, and no CHARSET.
        assert_eq!(
            query.search("UNDELETED", true).render(true),
            "UID SEARCH UNDELETED TEXT \"Grüße\" FROM \"Anna Berger\""
        );
        assert_eq!(
            query.sort("UNDELETED FLAGGED", true).render(false),
            "UID SORT (REVERSE ARRIVAL) UTF-8 UNDELETED FLAGGED TEXT {7} FROM \"Anna Berger\""
        );
        assert_eq!(
            Query::new(None, false)
                .sort("UNDELETED", false)
                .render(false),
            "UID SORT (ARRIVAL) US-ASCII UNDELETED"
        );
    }

    #[test]
    fn reads_negations_and_sizes() {
        assert_eq!(
            parse(
                "-spam -\"daily digest\" larger:5M smaller:100kb larger:2048 e-mail - -  larger:lots"
            ),
            vec![
                Term::Not(Box::new(Term::Text("spam".into()))),
                Term::Not(Box::new(Term::Text("daily digest".into()))),
                Term::Larger(5 * 1024 * 1024),
                Term::Smaller(100 * 1024),
                Term::Larger(2048),
                Term::Text("e-mail".into()),
                Term::Text("larger:lots".into()),
            ]
        );
        assert_eq!(bytes("1K"), Some(1024));
        assert_eq!(bytes("3mb"), Some(3 * 1024 * 1024));
        assert_eq!(bytes("M"), None);
        assert_eq!(bytes("99999999999999999999K"), None);
        let query = Query::new(Some("invoice -paid larger:1K"), false);
        assert_eq!(
            query.search("UNDELETED", false).render(false),
            "UID SEARCH UNDELETED TEXT \"invoice\" NOT TEXT \"paid\" LARGER 1024"
        );
    }

    #[test]
    fn negates_operators_and_groups() {
        let not = |term| Term::Not(Box::new(term));
        assert_eq!(
            parse(
                "-from:anna -subject:\"Q3 report\" -is:unread -{from:a b} -{one} -\"from:x\" -to: --a -{open"
            ),
            vec![
                not(Term::From("anna".into())),
                not(Term::Subject("Q3 report".into())),
                not(Term::Unseen),
                not(Term::Any(vec![
                    Term::From("a".into()),
                    Term::Text("b".into())
                ])),
                not(Term::Text("one".into())),
                not(Term::Text("from:x".into())),
                not(Term::Text("-a".into())),
                not(Term::Text("{open".into())),
            ]
        );
        let query = Query::new(Some("invoice -from:anna -{to:a b c}"), false);
        assert_eq!(
            query.search("UNDELETED", false).render(false),
            "UID SEARCH UNDELETED TEXT \"invoice\" NOT FROM \"anna\" NOT OR TO \"a\" OR TEXT \"b\" TEXT \"c\""
        );
        let query = Query::new(Some("-from:Jürgen"), false);
        assert_eq!(
            query.search("UNDELETED", false).render(false),
            "UID SEARCH CHARSET UTF-8 UNDELETED NOT FROM {7}"
        );
    }

    #[test]
    fn finds_any_of_several() {
        assert_eq!(
            parse("{from:anna from:\"Ben {B}\"} {one} {} {open x} {a \"b c\" d}"),
            vec![
                Term::Any(vec![
                    Term::From("anna".into()),
                    Term::From("Ben {B}".into())
                ]),
                Term::Text("one".into()),
                Term::Any(vec![Term::Text("open".into()), Term::Text("x".into())]),
                Term::Any(vec![
                    Term::Text("a".into()),
                    Term::Text("b c".into()),
                    Term::Text("d".into()),
                ]),
            ]
        );
        // Not a group: just words.
        assert_eq!(
            parse("{never closed"),
            vec![Term::Text("{never".into()), Term::Text("closed".into())]
        );
        assert_eq!(parse("a}"), vec![Term::Text("a}".into())]);
        let query = Query::new(Some("{from:a from:b from:Jürgen} -paid"), false);
        assert_eq!(
            query.search("UNDELETED", true).render(true),
            "UID SEARCH UNDELETED OR FROM \"a\" OR FROM \"b\" FROM \"Jürgen\" NOT TEXT \"paid\""
        );
        assert_eq!(
            query.search("UNDELETED", false).render(false),
            "UID SEARCH CHARSET UTF-8 UNDELETED OR FROM \"a\" OR FROM \"b\" FROM {7} NOT TEXT \"paid\""
        );
    }

    #[test]
    fn gives_gmail_the_whole_text() {
        let query = Query::new(Some(" from:anna has:attachment "), true);
        assert_eq!(
            query.search("UNDELETED", true).render(true),
            "UID SEARCH UNDELETED X-GM-RAW \"from:anna has:attachment\""
        );
        assert_eq!(Query::new(Some(""), true), Query::default());
    }
}
