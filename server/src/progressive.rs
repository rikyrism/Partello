//! Watching an MP4 while it is still being uploaded.
//!
//! Works for files whose index (`moov`) comes before the media data: then the
//! part that has arrived is playable. The index also says at which byte each
//! second of the film starts, so the server knows how far everyone can watch
//! right now ([`Timeline::playable`]) and holds the room before that edge.
//!
//! The file is served as if it were complete, with its final size; a response
//! that reaches the end of what has arrived simply waits for more bytes. To a
//! player that looks like a slow server, which every browser handles.
//!
//! Uploaded files are untrusted: every size and count read here is checked.

#[cfg(not(target_arch = "wasm32"))]
use std::{io::SeekFrom, path::Path, time::Duration};

#[cfg(not(target_arch = "wasm32"))]
use axum::{
    body::{Body, Bytes},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
#[cfg(not(target_arch = "wasm32"))]
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt},
    sync::watch,
};

/// Index sizes of real films stay well below this (a few MB).
const MOOV_MAX: u64 = 64 * 1024 * 1024;
/// Boxes allowed before the index (`ftyp`, `free`, …).
const BOXES_MAX: usize = 32;
/// A response waiting for bytes gives up after this long without any; the
/// player then asks again.
#[cfg(not(target_arch = "wasm32"))]
const WAIT_MAX: Duration = Duration::from_secs(300);
#[cfg(not(target_arch = "wasm32"))]
const READ_BYTES: u64 = 64 * 1024;

/// What the start of a growing file says about early playback.
#[derive(Debug)]
pub enum Scan {
    /// The index has not fully arrived yet.
    NeedMore,
    /// Cannot play before the upload is complete.
    No,
    Yes(Timeline),
}

/// How many bytes are needed to watch up to a point, per track.
#[derive(Debug, Clone, PartialEq)]
pub struct Timeline {
    /// `(bytes, seconds)`, both rising.
    tracks: Vec<Vec<(u64, f64)>>,
    pub duration: f64,
}

impl Timeline {
    /// Seconds that can be watched once `received` bytes are here.
    pub fn playable(&self, received: u64) -> f64 {
        self.tracks
            .iter()
            .map(|t| match t.partition_point(|(need, _)| *need <= received) {
                0 => 0.0,
                n => t[n - 1].1,
            })
            .fold(self.duration, f64::min)
    }
}

/// Looks for the index in the first `received` bytes of `path`.
#[cfg(not(target_arch = "wasm32"))]
pub async fn scan(path: &Path, received: u64) -> std::io::Result<Scan> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut pos = 0u64;
    for _ in 0..BOXES_MAX {
        if pos + 16 > received {
            return Ok(Scan::NeedMore);
        }
        let mut head = [0u8; 16];
        file.seek(SeekFrom::Start(pos)).await?;
        file.read_exact(&mut head).await?;
        let kind = &head[4..8];
        let size = match be32(&head, 0).unwrap_or(0) {
            1 => u64::from_be_bytes(head[8..16].try_into().unwrap()),
            n => u64::from(n),
        };
        // The media data comes first (or the box is broken): the index is behind it.
        if size < 8 || kind == b"mdat" || kind == b"moof" || (pos == 0 && kind != b"ftyp") {
            return Ok(Scan::No);
        }
        let Some(end) = pos.checked_add(size) else {
            return Ok(Scan::No);
        };
        if kind == b"moov" {
            if size > MOOV_MAX {
                return Ok(Scan::No);
            }
            if end > received {
                return Ok(Scan::NeedMore);
            }
            let mut moov = vec![0u8; size as usize];
            file.seek(SeekFrom::Start(pos)).await?;
            file.read_exact(&mut moov).await?;
            return Ok(boxes(&moov)
                .first()
                .and_then(|(_, body)| timeline(body))
                .map_or(Scan::No, Scan::Yes));
        }
        pos = end;
    }
    Ok(Scan::No)
}

pub(crate) fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

fn be64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at.checked_add(8)?)?.try_into().ok()?))
}

/// The boxes directly inside `b`; stops at the first broken one.
pub(crate) fn boxes(b: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while let (Some(size), Some(kind)) = (be32(b, at), b.get(at + 4..at + 8)) {
        let (head, size) = match size {
            0 => (8, b.len() - at),
            1 => match be64(b, at + 8).and_then(|n| usize::try_from(n).ok()) {
                Some(n) => (16, n),
                None => break,
            },
            n => (8, n as usize),
        };
        let Some(end) = at.checked_add(size).filter(|e| *e <= b.len() && size >= head) else {
            break;
        };
        out.push((kind.try_into().unwrap(), &b[at + head..end]));
        at = end;
    }
    out
}

pub(crate) fn child<'a>(b: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes(b).into_iter().find(|(k, _)| k == kind).map(|(_, body)| body)
}

pub(crate) fn timeline(moov: &[u8]) -> Option<Timeline> {
    // Fragmented files keep their index in pieces between the media data.
    if child(moov, b"mvex").is_some() {
        return None;
    }
    let mut tracks = Vec::new();
    let mut duration = None;
    for (_, trak) in boxes(moov).into_iter().filter(|(k, _)| k == b"trak") {
        let mdia = child(trak, b"mdia")?;
        let kind = child(mdia, b"hdlr")?.get(8..12)?;
        if kind != b"vide" && kind != b"soun" {
            continue;
        }
        let (points, length) = track(mdia)?;
        if kind == b"vide" && duration.is_none() {
            duration = Some(length);
        }
        tracks.push(points);
    }
    Some(Timeline {
        tracks,
        duration: duration.filter(|d| d.is_finite() && *d > 0.0)?,
    })
}

/// One track's `(bytes, seconds)` points, about one per second, and its length.
fn track(mdia: &[u8]) -> Option<(Vec<(u64, f64)>, f64)> {
    let mdhd = child(mdia, b"mdhd")?;
    let scale = be32(mdhd, if *mdhd.first()? == 1 { 20 } else { 12 }).filter(|s| *s > 0)?;
    let stbl = child(child(mdia, b"minf")?, b"stbl")?;
    // Runs of samples with the same length: (count, length).
    let stts = child(stbl, b"stts")?;
    let mut runs = table(stts, 8)?.map(|e| (u64::from(be32(e, 0).unwrap_or(0)), u64::from(be32(e, 4).unwrap_or(0))));
    // From which chunk on (1-based) a chunk holds how many samples.
    let stsc: Vec<(u64, u64)> = table(child(stbl, b"stsc")?, 12)?
        .map(|e| (u64::from(be32(e, 0).unwrap_or(0)), u64::from(be32(e, 4).unwrap_or(0))))
        .collect();
    let offsets: Vec<u64> = match child(stbl, b"stco") {
        Some(b) => table(b, 4)?.map(|e| u64::from(be32(e, 0).unwrap_or(0))).collect(),
        None => table(child(stbl, b"co64")?, 8)?.map(|e| be64(e, 0).unwrap_or(0)).collect(),
    };
    if offsets.is_empty() || stsc.is_empty() {
        return None;
    }

    let mut points: Vec<(u64, f64)> = Vec::new();
    let (mut run, mut time, mut need, mut at) = (runs.next().unwrap_or((0, 0)), 0u64, 0u64, 0usize);
    for (i, offset) in offsets.iter().enumerate() {
        // Everything before this chunk is here once its first byte is.
        need = need.max(*offset);
        let seconds = time as f64 / f64::from(scale);
        if points.last().is_none_or(|(_, t)| seconds >= t + 1.0) {
            points.push((need, seconds));
        }
        while stsc.get(at + 1).is_some_and(|(first, _)| *first <= i as u64 + 1) {
            at += 1;
        }
        let mut samples = stsc[at].1;
        while samples > 0 {
            if run.0 == 0 {
                match runs.next() {
                    Some(r) => run = r,
                    None => break,
                }
                continue;
            }
            let n = samples.min(run.0);
            time = time.saturating_add(n.saturating_mul(run.1));
            run.0 -= n;
            samples -= n;
        }
    }
    Some((points, time as f64 / f64::from(scale)))
}

/// The rows of a table box: version/flags, a count, then rows of `width` bytes.
fn table(b: &[u8], width: usize) -> Option<std::slice::ChunksExact<'_, u8>> {
    let count = be32(b, 4)? as usize;
    let len = count.checked_mul(width)?;
    Some(b.get(8..8usize.checked_add(len)?)?.chunks_exact(width))
}

/// `Range: bytes=…` as `(first, last)`. `Ok(None)`: send everything.
#[cfg(not(target_arch = "wasm32"))]
fn parse_range(headers: &HeaderMap, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(value) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) else {
        return Ok(None);
    };
    let Some(spec) = value.strip_prefix("bytes=").filter(|s| !s.contains(',')) else {
        return Ok(None);
    };
    let (from, to) = spec.split_once('-').ok_or(())?;
    let (from, to) = (from.trim(), to.trim());
    let (first, last) = if from.is_empty() {
        let n: u64 = to.parse().map_err(|_| ())?;
        if n == 0 {
            return Err(());
        }
        (size.saturating_sub(n), size - 1)
    } else {
        let first = from.parse().map_err(|_| ())?;
        let last = if to.is_empty() {
            size - 1
        } else {
            to.parse::<u64>().map_err(|_| ())?.min(size - 1)
        };
        (first, last)
    };
    if first > last { Err(()) } else { Ok(Some((first, last))) }
}

/// Serves a file of `size` bytes that is still arriving; `received` follows it.
#[cfg(not(target_arch = "wasm32"))]
pub fn serve(file: tokio::fs::File, size: u64, received: watch::Receiver<u64>, headers: &HeaderMap) -> Response {
    let range = match parse_range(headers, size) {
        Ok(r) => r,
        Err(()) => {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{size}"))],
            )
                .into_response();
        }
    };
    let (first, last) = range.unwrap_or((0, size - 1));
    let state = Tail {
        file,
        received,
        pos: first,
        end: last + 1,
        placed: false,
    };
    let body = Body::from_stream(futures_util::stream::try_unfold(state, |mut t| async move {
        Ok::<_, std::io::Error>(t.next().await?.map(|bytes| (bytes, t)))
    }));
    let mut res = Response::new(body);
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, "video/mp4".parse().unwrap());
    h.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    h.insert(header::CONTENT_LENGTH, (last + 1 - first).into());
    if range.is_some() {
        h.insert(header::CONTENT_RANGE, format!("bytes {first}-{last}/{size}").parse().unwrap());
        *res.status_mut() = StatusCode::PARTIAL_CONTENT;
    }
    res
}

#[cfg(not(target_arch = "wasm32"))]
struct Tail {
    file: tokio::fs::File,
    received: watch::Receiver<u64>,
    pos: u64,
    end: u64,
    placed: bool,
}

#[cfg(not(target_arch = "wasm32"))]
impl Tail {
    async fn next(&mut self) -> std::io::Result<Option<Bytes>> {
        if self.pos >= self.end {
            return Ok(None);
        }
        let mut closed = false;
        let here = loop {
            let here = (*self.received.borrow_and_update()).min(self.end);
            if here > self.pos {
                break here;
            }
            if closed {
                return Err(std::io::Error::other("the upload was cancelled"));
            }
            match tokio::time::timeout(WAIT_MAX, self.received.changed()).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => closed = true,
                Err(_) => return Err(std::io::ErrorKind::TimedOut.into()),
            }
        };
        if !self.placed {
            self.file.seek(SeekFrom::Start(self.pos)).await?;
            self.placed = true;
        }
        let mut buf = vec![0u8; (here - self.pos).min(READ_BYTES) as usize];
        self.file.read_exact(&mut buf).await?;
        self.pos += buf.len() as u64;
        Ok(Some(buf.into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bx(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        [&(body.len() as u32 + 8).to_be_bytes()[..], kind, body].concat()
    }

    fn words(w: &[u32]) -> Vec<u8> {
        w.iter().flat_map(|n| n.to_be_bytes()).collect()
    }

    fn trak(kind: &[u8; 4], offsets: &[u32]) -> Vec<u8> {
        // One sample of 1 s per chunk, timescale 10.
        let hdlr = [&words(&[0, 0])[..], kind, &[0; 12]].concat();
        let table = [
            bx(b"stts", &words(&[0, 1, offsets.len() as u32, 10])),
            bx(b"stsc", &words(&[0, 1, 1, 1, 1])),
            bx(b"stco", &[words(&[0, offsets.len() as u32]), words(offsets)].concat()),
        ]
        .concat();
        let mdia = [
            bx(b"mdhd", &words(&[0, 0, 0, 10, 0])),
            bx(b"hdlr", &hdlr),
            bx(b"minf", &bx(b"stbl", &table)),
        ]
        .concat();
        bx(b"trak", &bx(b"mdia", &mdia))
    }

    /// An MP4 of `seconds`, one 1000-byte picture and one 100-byte sound chunk
    /// per second, index first.
    fn sample_mp4(seconds: u32) -> Vec<u8> {
        let build = |base: u32| {
            let v: Vec<u32> = (0..seconds).map(|i| base + i * 1100).collect();
            let a: Vec<u32> = v.iter().map(|o| o + 1000).collect();
            [
                bx(b"ftyp", b"isom\0\0\0\0"),
                bx(b"moov", &[trak(b"vide", &v), trak(b"soun", &a)].concat()),
            ]
            .concat()
        };
        let base = build(0).len() as u32 + 8;
        [build(base), bx(b"mdat", &vec![7u8; seconds as usize * 1100])].concat()
    }

    async fn scan_bytes(bytes: &[u8]) -> Scan {
        let path = std::env::temp_dir().join(format!("partello-scan-{}", uuid::Uuid::new_v4()));
        std::fs::write(&path, bytes).unwrap();
        let r = scan(&path, bytes.len() as u64).await.unwrap();
        std::fs::remove_file(path).unwrap();
        r
    }

    #[tokio::test]
    async fn knows_how_far_an_arriving_film_can_play() {
        let film = sample_mp4(60);
        let media = film.len() as u64 - 60 * 1100;
        assert!(matches!(scan_bytes(&film[..100]).await, Scan::NeedMore));
        let Scan::Yes(t) = scan_bytes(&film[..media as usize + 10]).await else {
            panic!("playable")
        };
        assert_eq!(t.duration, 60.0);
        assert_eq!(t.playable(0), 0.0);
        // The picture of second 30 started, its sound did not: 29 s are safe.
        assert_eq!(t.playable(media + 30 * 1100 + 500), 29.0);
        assert_eq!(t.playable(film.len() as u64), 59.0);
    }

    #[tokio::test]
    async fn refuses_files_that_cannot_play_early() {
        let film = sample_mp4(3);
        let moov = film.windows(4).position(|w| w == b"moov").unwrap() - 4;
        let mdat = film.windows(4).position(|w| w == b"mdat").unwrap() - 4;
        let index_last = [&film[..moov], &film[mdat..], &film[moov..mdat]].concat();
        assert!(matches!(scan_bytes(&index_last).await, Scan::No));
        assert!(matches!(scan_bytes(b"<html>this is not a video</html>").await, Scan::No));
        // Any damaged byte is an answer, never a panic or an endless loop.
        for i in 0..mdat {
            for v in [0u8, 1, 0x7f, 0xff] {
                let mut broken = film.clone();
                broken[i] = v;
                let _ = scan_bytes(&broken).await;
            }
        }
    }

    #[test]
    fn ranges() {
        let get = |v: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::RANGE, v.parse().unwrap());
            parse_range(&h, 100)
        };
        assert_eq!(parse_range(&HeaderMap::new(), 100), Ok(None));
        assert_eq!(get("bytes=0-"), Ok(Some((0, 99))));
        assert_eq!(get("bytes=10-19"), Ok(Some((10, 19))));
        assert_eq!(get("bytes=90-500"), Ok(Some((90, 99))));
        assert_eq!(get("bytes=-10"), Ok(Some((90, 99))));
        assert_eq!(get("bytes=100-"), Err(()));
        assert_eq!(get("bytes=5-2"), Err(()));
        assert_eq!(get("bytes=-0"), Err(()));
        assert_eq!(get("bytes=x-"), Err(()));
        assert_eq!(get("bytes=0-1,5-6"), Ok(None));
    }
}
