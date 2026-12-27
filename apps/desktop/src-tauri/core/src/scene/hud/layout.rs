//! Where a panel lands, in HUD units: a screen is always 480 units tall.

/// Reference screen for telling what covers it; 16:9.
pub const WIDE: f64 = 480.0 * 16.0 / 9.0;
pub const TALL: f64 = 480.0;
/// Panels placed beyond this were put there to hide them.
pub const OUT_OF_SIGHT: f64 = 2000.0;

/// One piece of a position such as `c-20`, `rs1` or the `+5` in `cs-0.5+5`.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Term {
    negative: bool,
    /// `r` counts from the far edge and `c` from the middle.
    edge: Option<char>,
    /// `s` counts in the panel's own size and `p` in its parent's.
    unit: Option<char>,
    value: f64,
}

fn terms(text: &str) -> Vec<Term> {
    let mut out = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let b = rest.as_bytes();
        let mut i = 0;
        let mut take = |options: &str| {
            let c = b.get(i).map(|c| char::from(c.to_ascii_lowercase()))?;
            options.contains(c).then(|| {
                i += 1;
                c
            })
        };
        let sign = if out.is_empty() { None } else { take("+-") };
        let edge = take("rc");
        let unit = take("sp");
        let at = i;
        if matches!(b.get(i), Some(b'-' | b'+')) {
            i += 1;
        }
        while matches!(b.get(i), Some(b'0'..=b'9' | b'.')) {
            i += 1;
        }
        if i == 0 {
            break;
        }
        out.push(Term {
            negative: sign == Some('-'),
            edge,
            unit,
            value: super::tree::number(Some(&rest[at..i]), 0.0),
        });
        rest = &rest[i..];
    }
    out
}

/// `own` is the panel's size and `whole` its parent's, along one direction.
pub fn position(text: Option<&str>, own: f64, whole: f64) -> f64 {
    terms(text.unwrap_or_default())
        .iter()
        .map(|t| {
            let part = match t.unit {
                Some('s') => own * t.value,
                Some(_) => whole * t.value,
                None => t.value.trunc(),
            };
            let at = match t.edge {
                Some('r') => whole - part,
                Some(_) => whole / 2.0 + part,
                None => part,
            };
            if t.negative {
                -at
            } else {
                at
            }
        })
        .sum()
}

/// A size such as `120`, `f0`, `p0.5` or `o1`. `other` is the size along the other direction.
pub fn size(text: Option<&str>, whole: f64, other: f64) -> f64 {
    let text = text.unwrap_or_default().trim().to_lowercase();
    let n = super::tree::number(
        Some(text.trim_start_matches(|c: char| c.is_alphabetic())),
        0.0,
    );
    match text.chars().next() {
        Some('f') => whole - n,
        Some('o') => other * n,
        Some('p') => whole * n,
        _ => n.trunc(),
    }
}

/// Whether a size is a plain number of units.
pub fn is_plain(text: Option<&str>) -> bool {
    text.is_some_and(|t| t.trim().starts_with(|c: char| c.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_like_the_game() {
        let at = |text| position(Some(text), 100.0, 640.0);
        assert_eq!(at("25"), 25.0);
        assert_eq!(at("-25"), -25.0);
        assert_eq!(at("c-20"), 300.0);
        assert_eq!(at("R88"), 552.0);
        assert_eq!(at("r-5"), 645.0);
        assert_eq!(at("cs-0.5"), 270.0);
        assert_eq!(at("cs-0.5+20"), 290.0);
        assert_eq!(at("rs1-20"), 520.0);
        assert_eq!(at("p.5"), 320.0);
        assert_eq!(at("junk"), 0.0);
        assert_eq!(size(Some("f20"), 640.0, 0.0), 620.0);
        assert_eq!(size(Some("o1"), 640.0, 33.0), 33.0);
        assert_eq!(size(Some("p0.5"), 640.0, 0.0), 320.0);
    }
}
