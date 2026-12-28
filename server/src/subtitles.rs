//! Reading subtitle files: their text encoding and language.

/// Text of a subtitle file as UTF-8, whatever it was saved in, and the
/// encoding it was in.
pub(crate) fn to_utf8(raw: &[u8]) -> (String, &'static encoding_rs::Encoding) {
    if let Some((encoding, bom)) = encoding_rs::Encoding::for_bom(raw) {
        return (encoding.decode_without_bom_handling(&raw[bom..]).0.into_owned(), encoding);
    }
    if let Ok(text) = std::str::from_utf8(raw) {
        return (text.to_string(), encoding_rs::UTF_8);
    }
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(raw, true);
    let encoding = detector.guess(None, chardetng::Utf8Detection::Deny);
    (encoding.decode_without_bom_handling(raw).0.into_owned(), encoding)
}

/// The language of a subtitle file, from tags in its name (`film.id.srt`,
/// `film [ENG].srt`, `film.chs.ass`) or else a Chinese text encoding.
pub(crate) fn guess_lang(name: &str, encoding: &'static encoding_rs::Encoding) -> Option<String> {
    // The stored name may have lost its extension already; extensions never match a tag.
    let lower = name.to_lowercase();
    for word in lower.split(|c: char| !c.is_alphanumeric()).rev() {
        let lang = match word {
            "id" | "ind" | "indo" | "indonesia" | "indonesian" | "bahasa" => "id",
            "en" | "eng" | "english" => "en",
            "zh" | "chi" | "zho" | "chs" | "cht" | "chinese" | "简体" | "繁体" | "中文" | "sc" | "tc" => "zh",
            "ms" | "may" | "malay" | "melayu" => "ms",
            "ja" | "jpn" | "japanese" => "ja",
            "ko" | "kor" | "korean" => "ko",
            _ => continue,
        };
        return Some(lang.into());
    }
    if [encoding_rs::GBK, encoding_rs::GB18030, encoding_rs::BIG5].contains(&encoding) {
        return Some("zh".into());
    }
    None
}
