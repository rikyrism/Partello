//! Subtitle files as WebVTT, the only format browsers show. The Rust server
//! leaves this to ffmpeg, which cannot run in a Worker.

/// `kind` is the file's extension: `srt`, `vtt`, `ass` or `ssa`. `offset`
/// seconds are added to every time. `None` when there is no subtitle in it.
pub fn to_vtt(text: &str, kind: &str, offset: f64) -> Option<String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let cues = if matches!(kind, "ass" | "ssa") { ass(&text) } else { srt(&text) };
    let mut out = String::from("WEBVTT\n");
    let mut any = false;
    for (start, end, body) in cues {
        let (start, end) = (start + offset, end + offset);
        if end <= 0.0 || end <= start || body.trim().is_empty() {
            continue;
        }
        any = true;
        out.push_str(&format!("\n{} --> {}\n{}\n", stamp(start.max(0.0)), stamp(end), body.trim()));
    }
    any.then_some(out)
}

fn stamp(s: f64) -> String {
    let ms = (s * 1000.0).round() as u64;
    format!("{:02}:{:02}:{:02}.{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
}

/// `1:02:03,456`, `02:03.456`, `0:02:03.45`.
fn time(s: &str) -> Option<f64> {
    let mut total = 0.0;
    let s = s.trim().replace(',', ".");
    for part in s.split(':') {
        let n: f64 = part.trim().parse().ok()?;
        if !(0.0..100_000.0).contains(&n) {
            return None;
        }
        total = total * 60.0 + n;
    }
    Some(total)
}

type Cue = (f64, f64, String);

fn srt(text: &str) -> Vec<Cue> {
    let mut out = Vec::new();
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((from, to)) = line.split_once("-->") else { continue };
        let to = to.split_whitespace().next().unwrap_or("");
        let (Some(from), Some(to)) = (time(from), time(to)) else { continue };
        let mut body = Vec::new();
        while let Some(l) = lines.peek() {
            if l.trim().is_empty() || l.contains("-->") {
                break;
            }
            body.push(markup(lines.next().unwrap()));
        }
        out.push((from, to, body.join("\n")));
    }
    out
}

/// Drops `<font …>` and `{\an8}`, which players would show as text.
fn markup(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(at) = rest.find(['<', '{']) {
        let close = if rest.as_bytes()[at] == b'<' { '>' } else { '}' };
        out.push_str(&rest[..at]);
        let Some(len) = rest[at..].find(close) else {
            rest = &rest[at..];
            break;
        };
        let tag = &rest[at..=at + len];
        let keep = ["<i>", "</i>", "<b>", "</b>", "<u>", "</u>"].contains(&tag.to_ascii_lowercase().as_str());
        if keep {
            out.push_str(&tag.to_ascii_lowercase());
        } else if close == '}' && !tag.starts_with("{\\") {
            out.push_str(tag);
        }
        rest = &rest[at + len + 1..];
    }
    out.push_str(rest);
    out
}

fn ass(text: &str) -> Vec<Cue> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Some(rest) = line.strip_prefix("Dialogue:") else { continue };
        // Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
        let fields: Vec<&str> = rest.splitn(10, ',').collect();
        let [_, start, end, .., body] = fields.as_slice() else { continue };
        if fields.len() < 10 || body.contains("\\p1") {
            continue; // a drawing, not words
        }
        let (Some(start), Some(end)) = (time(start), time(end)) else { continue };
        let mut words = String::new();
        let mut inside = false;
        for c in body.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " ").chars() {
            match c {
                '{' => inside = true,
                '}' => inside = false,
                c if !inside => words.push(c),
                _ => {}
            }
        }
        out.push((start, end, words));
    }
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    out
}
