//! 与传输及数据库无关的领域规则。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub start: u64,
    pub end: u64,
}
impl Span {
    pub fn length(self) -> u64 {
        self.end - self.start + 1
    }
    pub fn parse(range: Option<&str>, total: u64) -> Option<Self> {
        let last = total.checked_sub(1)?;
        let Some(range) = range else {
            return Some(Self {
                start: 0,
                end: last,
            });
        };
        let (a, b) = range.trim().strip_prefix("bytes=")?.split_once('-')?;
        let (start, end) = if a.is_empty() {
            (total.saturating_sub(b.parse::<u64>().ok()?), last)
        } else {
            (
                a.parse().ok()?,
                if b.is_empty() {
                    last
                } else {
                    b.parse::<u64>().ok()?.min(last)
                },
            )
        };
        (start <= end && end < total).then_some(Self { start, end })
    }
}
pub fn deadline(start: i64, hours: i64) -> Option<i64> {
    (hours > 0).then_some(())?;
    start.checked_add(hours.checked_mul(3600)?)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges() {
        for s in ["bytes=-0", "bytes=3-", "bytes=2-1", "bytes=bad"] {
            assert!(Span::parse(Some(s), 3).is_none())
        }
        assert_eq!(
            Span::parse(Some("bytes=-2"), 4),
            Some(Span { start: 2, end: 3 })
        );
        assert_eq!(
            Span::parse(Some("bytes=2-99"), 4),
            Span::parse(Some("bytes=2-"), 4)
        );
    }
    #[test]
    fn clock() {
        assert_eq!(deadline(100, 24), Some(86500));
        assert_eq!(deadline(100, 0), None);
        assert_eq!(deadline(100, 2), Some(7300))
    }
}
