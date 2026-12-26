//! Bounded container/frame validation for local PCM WAV and MPEG Layer III.
//! Metadata stays opaque. No codec, process, device or network is invoked.

pub(super) fn is_candidate(bytes: &[u8]) -> bool {
    (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"))
        || bytes.starts_with(b"ID3")
        || bytes
            .get(..2)
            .is_some_and(|header| header[0] == 0xff && header[1] & 0xe0 == 0xe0)
}

pub(super) fn inspect(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"RIFF") {
        wav(bytes).then_some("audio/wav")
    } else {
        mp3(bytes).then_some("audio/mpeg")
    }
}

fn le16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(offset..offset + 2)?.try_into().ok()?,
    ))
}

fn le32(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}

fn pcm_alignment(fmt: &[u8]) -> Option<usize> {
    let tag = le16(fmt, 0)?;
    let channels = u32::from(le16(fmt, 2)?);
    let sample_rate = le32(fmt, 4)?;
    let byte_rate = le32(fmt, 8)?;
    let alignment = u32::from(le16(fmt, 12)?);
    let bits = le16(fmt, 14)?;
    if channels == 0
        || sample_rate == 0
        || !matches!(bits, 8 | 16 | 24 | 32)
        || channels.checked_mul(u32::from(bits / 8))? != alignment
        || sample_rate.checked_mul(alignment)? != byte_rate
    {
        return None;
    }
    // WinRT commonly returns WAVEFORMATEX (18 bytes, cbSize = 0).
    if fmt.len() != 16 && usize::from(le16(fmt, 16)?).checked_add(18)? != fmt.len() {
        return None;
    }
    match tag {
        1 => {}
        0xfffe => {
            let valid_bits = le16(fmt, 18)?;
            let channel_mask = le32(fmt, 20)?;
            const PCM_GUID: &[u8] = &[
                1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71,
            ];
            if valid_bits == 0
                || valid_bits > bits
                || (channel_mask != 0 && channel_mask.count_ones() != channels)
                || fmt.get(24..40) != Some(PCM_GUID)
            {
                return None;
            }
        }
        _ => return None,
    }
    Some(alignment as usize)
}

fn wav(bytes: &[u8]) -> bool {
    let Some(declared) = le32(bytes, 4).and_then(|size| (size as usize).checked_add(8)) else {
        return false;
    };
    if bytes.get(..4) != Some(b"RIFF")
        || bytes.get(8..12) != Some(b"WAVE")
        || declared != bytes.len()
    {
        return false;
    }
    let mut chunks = &bytes[12..];
    let mut alignment = None;
    let mut has_data = false;
    while !chunks.is_empty() {
        let Some(header) = chunks.get(..8) else {
            return false;
        };
        let size = le32(header, 4).unwrap() as usize;
        let Some(end) = size.checked_add(8) else {
            return false;
        };
        let Some(payload) = chunks.get(8..end) else {
            return false;
        };
        let Some(rest) = end.checked_add(size & 1).and_then(|end| chunks.get(end..)) else {
            return false;
        };
        match &header[..4] {
            b"fmt " => {
                if alignment.is_some() {
                    return false;
                }
                alignment = pcm_alignment(payload);
                if alignment.is_none() {
                    return false;
                }
            }
            b"data" => {
                let Some(alignment) = alignment else {
                    return false;
                };
                if has_data || payload.is_empty() || payload.len() % alignment != 0 {
                    return false;
                }
                has_data = true;
            }
            _ => {}
        }
        chunks = rest;
    }
    has_data
}

#[derive(Clone, Copy)]
struct Frame {
    version: u8,
    sample_rate: u32,
    channels: usize,
    length: usize,
    crc: bool,
}

impl Frame {
    fn parse(bytes: &[u8]) -> Option<Self> {
        let header = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?);
        let version = ((header >> 19) & 3) as u8;
        let bitrate_index = ((header >> 12) & 15) as usize;
        let rate_index = ((header >> 10) & 3) as usize;
        if header >> 21 != 0x7ff
            || version == 1
            || (header >> 17) & 3 != 1
            || !(1..=14).contains(&bitrate_index)
            || rate_index == 3
            || header & 3 == 2
        {
            return None;
        }
        let rates = [44_100, 48_000, 32_000];
        let divisor = match version {
            3 => 1,
            2 => 2,
            _ => 4,
        };
        let sample_rate = rates[rate_index] / divisor;
        let bitrates = if version == 3 {
            [
                0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
            ]
        } else {
            [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
        };
        let coefficient = if version == 3 { 144 } else { 72 };
        let length =
            coefficient * bitrates[bitrate_index] * 1000 / sample_rate + ((header >> 9) & 1);
        Some(Self {
            version,
            sample_rate,
            channels: if (header >> 6) & 3 == 3 { 1 } else { 2 },
            length: length as usize,
            crc: header & (1 << 16) == 0,
        })
    }

    fn side_length(self) -> usize {
        match (self.version == 3, self.channels) {
            (true, 1) => 17,
            (true, _) => 32,
            (false, 1) => 9,
            (false, _) => 17,
        }
    }
}

struct Bits<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl Bits<'_> {
    fn read(&mut self, length: usize) -> Option<usize> {
        if self.position.checked_add(length)? > self.bytes.len() * 8 {
            return None;
        }
        let mut value = 0;
        for _ in 0..length {
            value = (value << 1)
                | usize::from((self.bytes[self.position / 8] >> (7 - self.position % 8)) & 1);
            self.position += 1;
        }
        Some(value)
    }
}

fn side_info(frame: Frame, bytes: &[u8]) -> Option<(usize, usize)> {
    let mut bits = Bits { bytes, position: 0 };
    let mpeg1 = frame.version == 3;
    let reservoir = bits.read(if mpeg1 { 9 } else { 8 })?;
    let private = if mpeg1 {
        7 - frame.channels * 2
    } else {
        frame.channels
    };
    bits.read(private)?;
    if mpeg1 {
        bits.read(frame.channels * 4)?;
    }
    let mut main_bits = 0;
    let granules = if mpeg1 { 2 } else { 1 };
    for _ in 0..granules * frame.channels {
        let part_bits = bits.read(12)?;
        let big_values = bits.read(9)?;
        if big_values > 288 {
            return None;
        }
        main_bits += part_bits;
        bits.read(8)?; // global_gain
        bits.read(if mpeg1 { 4 } else { 9 })?; // scalefac_compress
        let switched = bits.read(1)? != 0;
        if switched {
            let block_type = bits.read(2)?;
            let mixed = bits.read(1)? != 0;
            if block_type == 0 || (mixed && block_type != 2) {
                return None;
            }
        }
        for _ in 0..if switched { 2 } else { 3 } {
            if matches!(bits.read(5)?, 4 | 14) {
                return None;
            }
        }
        if switched {
            bits.read(9)?; // subblock_gain
        } else if bits.read(4)? + bits.read(3)? > 20 {
            return None;
        }
        bits.read(if mpeg1 { 3 } else { 2 })?;
    }
    (bits.position == bytes.len() * 8).then_some((reservoir, main_bits))
}

fn crc16(header: &[u8], side: &[u8]) -> u16 {
    let mut crc = 0xffffu16;
    for &byte in header.iter().chain(side) {
        for bit in (0..8).rev() {
            let feedback = (crc >> 15) ^ u16::from((byte >> bit) & 1);
            crc <<= 1;
            if feedback != 0 {
                crc ^= 0x8005;
            }
        }
    }
    crc
}

fn mp3_payload(mut bytes: &[u8]) -> Option<&[u8]> {
    if bytes.starts_with(b"ID3") {
        let header = bytes.get(..10)?;
        let allowed = match header[3] {
            2 => 0xc0,
            3 => 0xe0,
            4 => 0xf0,
            _ => return None,
        };
        if header[4] == 0xff || header[5] & !allowed != 0 {
            return None;
        }
        let mut length = 0usize;
        for &byte in &header[6..10] {
            if byte & 0x80 != 0 {
                return None;
            }
            length = (length << 7) | usize::from(byte);
        }
        bytes = bytes.get(10usize.checked_add(length)?..)?;
        if header[3] == 4 && header[5] & 0x10 != 0 {
            let footer = bytes.get(..10)?;
            if &footer[..3] != b"3DI" || footer[3..] != header[3..] {
                return None;
            }
            bytes = &bytes[10..];
        }
    }
    if bytes.len() >= 128 && bytes.get(bytes.len() - 128..bytes.len() - 125) == Some(b"TAG") {
        bytes = &bytes[..bytes.len() - 128];
    }
    Some(bytes)
}

fn mp3(bytes: &[u8]) -> bool {
    let Some(mut bytes) = mp3_payload(bytes) else {
        return false;
    };
    let mut first: Option<Frame> = None;
    let mut frames = 0;
    let mut main_bytes = 0usize;
    let mut main_end = 0usize;
    while !bytes.is_empty() {
        let Some(frame) = Frame::parse(bytes) else {
            return false;
        };
        if first.is_some_and(|first| {
            first.version != frame.version
                || first.sample_rate != frame.sample_rate
                || first.channels != frame.channels
        }) {
            return false;
        }
        let Some(body) = bytes.get(..frame.length) else {
            return false;
        };
        let side_start = if frame.crc { 6 } else { 4 };
        let side_end = side_start + frame.side_length();
        let Some(side) = body.get(side_start..side_end) else {
            return false;
        };
        if frame.crc && body.get(4..6) != Some(crc16(&body[2..4], side).to_be_bytes().as_slice()) {
            return false;
        }
        let Some((reservoir, main_bits)) = side_info(frame, side) else {
            return false;
        };
        let Some(start) = main_bytes.checked_sub(reservoir) else {
            return false;
        };
        main_bytes += body.len() - side_end;
        let end = start * 8 + main_bits;
        if start * 8 < main_end || end > main_bytes * 8 {
            return false;
        }
        main_end = end;
        first = Some(frame);
        frames += 1;
        bytes = &bytes[frame.length..];
    }
    // Two consecutive frames distinguish an audio stream from an isolated sync.
    frames >= 2
}

#[cfg(test)]
pub(super) mod fixtures {
    pub fn pcm_format(channels: u16, sample_rate: u32, bits: u16) -> Vec<u8> {
        let alignment = channels * (bits / 8);
        let mut fmt = 1u16.to_le_bytes().to_vec();
        fmt.extend(channels.to_le_bytes());
        fmt.extend(sample_rate.to_le_bytes());
        fmt.extend((sample_rate * u32::from(alignment)).to_le_bytes());
        fmt.extend(alignment.to_le_bytes());
        fmt.extend(bits.to_le_bytes());
        fmt
    }

    pub fn chunk(name: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut bytes = name.to_vec();
        bytes.extend((payload.len() as u32).to_le_bytes());
        bytes.extend_from_slice(payload);
        if payload.len() % 2 != 0 {
            bytes.push(0);
        }
        bytes
    }

    pub fn riff(chunks: &[Vec<u8>]) -> Vec<u8> {
        let mut bytes = b"RIFF".to_vec();
        let length = 4 + chunks.iter().map(Vec::len).sum::<usize>();
        bytes.extend((length as u32).to_le_bytes());
        bytes.extend(b"WAVE");
        for chunk in chunks {
            bytes.extend(chunk);
        }
        bytes
    }

    pub fn wav() -> Vec<u8> {
        riff(&[
            chunk(b"fmt ", &pcm_format(1, 16_000, 16)),
            chunk(b"data", &[0; 8]),
        ])
    }

    pub fn frame(header: [u8; 4]) -> Vec<u8> {
        let info = super::Frame::parse(&header).unwrap();
        let mut bytes = header.to_vec();
        bytes.resize(info.length, 0);
        if info.crc {
            let end = 6 + info.side_length();
            let crc = super::crc16(&bytes[2..4], &bytes[6..end]);
            bytes[4..6].copy_from_slice(&crc.to_be_bytes());
        }
        bytes
    }

    pub fn mp3() -> Vec<u8> {
        frame([0xff, 0xfb, 0x90, 0]).repeat(2)
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::*;
    use super::{inspect, Frame};

    #[test]
    fn bounded_arbitrary_and_truncated_inputs_never_panic() {
        let mut state = 0x5a1f_620d_u32;
        for length in 0..512 {
            let bytes = (0..length)
                .map(|_| {
                    state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    (state >> 24) as u8
                })
                .collect::<Vec<_>>();
            for prefix in [
                b"".as_slice(),
                b"RIFF",
                b"RIFFxxxxWAVE",
                b"ID3",
                &[0xff, 0xfb, 0x90, 0],
            ] {
                let candidate = [prefix, bytes.as_slice()].concat();
                let _ = inspect(&candidate);
            }
        }
    }

    #[test]
    fn pcm_widths_rates_channels_and_winrt_waveformatex_are_supported() {
        for channels in [1, 2, 6] {
            for rate in [8_000, 16_000, 22_050, 44_100, 48_000, 96_000] {
                for bits in [8, 16, 24, 32] {
                    let mut fmt = pcm_format(channels, rate, bits);
                    let data = vec![0; usize::from(channels * (bits / 8)) * 2];
                    assert_eq!(
                        inspect(&riff(&[chunk(b"fmt ", &fmt), chunk(b"data", &data)])),
                        Some("audio/wav")
                    );
                    fmt.extend(0u16.to_le_bytes());
                    assert_eq!(
                        inspect(&riff(&[chunk(b"fmt ", &fmt), chunk(b"data", &data)])),
                        Some("audio/wav")
                    );
                }
            }
        }
    }

    #[test]
    fn pcm_extensible_supports_valid_bits_channel_masks_and_subformat() {
        let mut fmt = pcm_format(2, 48_000, 32);
        fmt[..2].copy_from_slice(&0xfffeu16.to_le_bytes());
        fmt.extend(22u16.to_le_bytes());
        fmt.extend(24u16.to_le_bytes());
        fmt.extend(3u32.to_le_bytes());
        fmt.extend([
            1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71,
        ]);
        let validate =
            |fmt: &[u8]| inspect(&riff(&[chunk(b"fmt ", fmt), chunk(b"data", &[0; 16])]));
        assert_eq!(validate(&fmt), Some("audio/wav"));
        for (offset, value) in [(18, 0), (18, 33), (20, 1), (24, 3)] {
            let mut invalid = fmt.clone();
            invalid[offset] = value;
            assert_eq!(validate(&invalid), None);
        }
    }

    #[test]
    fn wav_metadata_and_word_alignment_are_accepted() {
        let bytes = riff(&[
            chunk(b"JUNK", b"odd"),
            chunk(b"fmt ", &pcm_format(1, 22_050, 16)),
            chunk(b"bext", &[0; 602]),
            chunk(b"LIST", b"INFOmetadata"),
            chunk(b"fact", &4u32.to_le_bytes()),
            chunk(b"data", &[0; 8]),
            chunk(b"cue ", &0u32.to_le_bytes()),
            chunk(b"iXML", b"<metadata/>"),
        ]);
        assert_eq!(inspect(&bytes), Some("audio/wav"));
        let odd_pcm = riff(&[
            chunk(b"fmt ", &pcm_format(1, 8_000, 8)),
            chunk(b"data", &[128]),
        ]);
        assert_eq!(inspect(&odd_pcm), Some("audio/wav"));
    }

    #[test]
    fn wav_rejects_forged_headers_truncation_and_unaccounted_trailing_bytes() {
        let valid = wav();
        for len in 0..valid.len() {
            assert_eq!(inspect(&valid[..len]), None, "prefix {len}");
        }
        let mut appended = valid.clone();
        appended.extend(b"<html>active</html>");
        assert_eq!(inspect(&appended), None);
        for (offset, value) in [(4, 0xff), (16, 0xff), (40, 0xff)] {
            let mut invalid = valid.clone();
            invalid[offset] = value;
            assert_eq!(inspect(&invalid), None);
        }
        assert_eq!(inspect(b"RIFFxxxxWAVE<html>fake</html>"), None);
    }

    #[test]
    fn wav_rejects_invalid_pcm_layouts_and_compressed_formats() {
        let fmt = pcm_format(2, 48_000, 16);
        for (offset, value) in [(0, 3), (0, 6), (0, 0x55), (2, 0), (8, 1), (12, 0), (14, 12)] {
            let mut invalid = fmt.clone();
            invalid[offset] = value;
            assert_eq!(
                inspect(&riff(&[chunk(b"fmt ", &invalid), chunk(b"data", &[0; 8])])),
                None
            );
        }
        let mut invalid = fmt.clone();
        invalid[4..8].fill(0);
        assert_eq!(
            inspect(&riff(&[chunk(b"fmt ", &invalid), chunk(b"data", &[0; 8])])),
            None
        );
        for data in [&[][..], &[0; 3][..]] {
            assert_eq!(
                inspect(&riff(&[chunk(b"fmt ", &fmt), chunk(b"data", data)])),
                None
            );
        }
        for extra in [vec![0], vec![1, 0], vec![0, 0, 7]] {
            let mut invalid = fmt.clone();
            invalid.extend(extra);
            assert_eq!(
                inspect(&riff(&[chunk(b"fmt ", &invalid), chunk(b"data", &[0; 8])])),
                None
            );
        }
    }

    #[test]
    fn wav_requires_one_format_and_one_ordered_data_chunk_with_padding() {
        let fmt = chunk(b"fmt ", &pcm_format(1, 16_000, 16));
        let data = chunk(b"data", &[0; 8]);
        for chunks in [
            vec![fmt.clone()],
            vec![data.clone()],
            vec![data.clone(), fmt.clone()],
            vec![fmt.clone(), fmt.clone(), data.clone()],
            vec![fmt.clone(), data.clone(), data.clone()],
        ] {
            assert_eq!(inspect(&riff(&chunks)), None);
        }
        let mut unpadded = chunk(b"JUNK", b"x");
        unpadded.pop();
        assert_eq!(inspect(&riff(&[fmt, data, unpadded])), None);
    }

    #[test]
    fn mp3_supports_mpeg_versions_mono_stereo_padding_and_variable_bitrate() {
        for version in [0xfb, 0xf3, 0xe3] {
            for mode in [0, 0x40, 0x80, 0xc0] {
                let mut bytes = frame([0xff, version, 0x90, mode]);
                bytes.extend(frame([0xff, version, 0xb2, mode]));
                assert_eq!(inspect(&bytes), Some("audio/mpeg"));
            }
        }
        let protected = frame([0xff, 0xfa, 0x90, 0]).repeat(2);
        assert_eq!(inspect(&protected), Some("audio/mpeg"));
        let mut corrupt = protected;
        corrupt[4] ^= 1;
        assert_eq!(inspect(&corrupt), None);
    }

    #[test]
    fn mp3_accepts_bounded_id3v2_and_id3v1_metadata() {
        for version in [2, 3, 4] {
            let mut bytes = vec![b'I', b'D', b'3', version, 0, 0, 0, 0, 0, 4];
            bytes.extend([0; 4]);
            bytes.extend(mp3());
            bytes.extend(b"TAG");
            bytes.extend([0; 125]);
            assert_eq!(inspect(&bytes), Some("audio/mpeg"));
        }
        let header = [b'I', b'D', b'3', 4, 0, 0x10, 0, 0, 0, 0];
        let mut bytes = header.to_vec();
        bytes.extend(b"3DI");
        bytes.extend(&header[3..]);
        bytes.extend(mp3());
        assert_eq!(inspect(&bytes), Some("audio/mpeg"));
        bytes[13] = 3;
        assert_eq!(inspect(&bytes), None);
    }

    #[test]
    fn mp3_rejects_id3_only_forged_sync_and_broken_frame_boundaries() {
        let valid = mp3();
        for len in 0..valid.len() {
            assert_eq!(inspect(&valid[..len]), None, "prefix {len}");
        }
        for fake in [
            b"ID3\x04\0\0\0\0\0\0".to_vec(),
            b"ID3<html>fake</html>".to_vec(),
            b"\xff\xfb\x90\0<html>fake</html>".to_vec(),
            [valid.as_slice(), b"<html>active</html>"].concat(),
            [b"junk".as_slice(), valid.as_slice()].concat(),
        ] {
            assert_eq!(inspect(&fake), None);
        }
        let mut wrong_boundary = frame([0xff, 0xfb, 0x90, 0]);
        wrong_boundary.push(0);
        wrong_boundary.extend(frame([0xff, 0xfb, 0x90, 0]));
        assert_eq!(inspect(&wrong_boundary), None);
    }

    #[test]
    fn mp3_rejects_reserved_fields_other_layers_and_stream_changes() {
        for header in [
            [0xff, 0xeb, 0x90, 0],
            [0xff, 0xfd, 0x90, 0],
            [0xff, 0xfb, 0, 0],
            [0xff, 0xfb, 0xf0, 0],
            [0xff, 0xfb, 0x9c, 0],
            [0xff, 0xfb, 0x90, 2],
        ] {
            let mut invalid = vec![0; 834];
            invalid[..4].copy_from_slice(&header);
            assert_eq!(inspect(&invalid), None);
        }
        for header in [
            [0xff, 0xf3, 0x90, 0],
            [0xff, 0xfb, 0x94, 0],
            [0xff, 0xfb, 0x90, 0xc0],
        ] {
            let mut bytes = frame([0xff, 0xfb, 0x90, 0]);
            bytes.extend(frame(header));
            assert_eq!(inspect(&bytes), None);
        }
    }

    #[test]
    fn mp3_rejects_invalid_metadata_sizes_versions_and_flags() {
        let base = [b'I', b'D', b'3', 4, 0, 0, 0, 0, 0, 0];
        for (offset, value) in [(3, 1), (3, 5), (4, 0xff), (5, 1), (6, 0x80), (9, 0x7f)] {
            let mut invalid = base.to_vec();
            invalid[offset] = value;
            invalid.extend(mp3());
            assert_eq!(inspect(&invalid), None);
        }
    }

    #[test]
    fn mp3_side_information_and_reservoir_are_validated() {
        fn set_bits(bytes: &mut [u8], offset: usize, length: usize, value: usize) {
            for index in 0..length {
                let position = offset + index;
                let mask = 1 << (7 - position % 8);
                bytes[position / 8] = (bytes[position / 8] & !mask)
                    | (u8::from(value & (1 << (length - index - 1)) != 0) * mask);
            }
        }
        for (offset, length, value) in [
            (0, 9, 1),
            (20 + 12, 9, 289),
            (20, 12, 4095),
            (20 + 33, 1, 1),
            (20 + 34, 5, 4),
            (20 + 34, 5, 14),
            (20 + 49, 7, 127),
        ] {
            let mut bytes = mp3();
            set_bits(&mut bytes[4..36], offset, length, value);
            assert_eq!(inspect(&bytes), None, "side field {offset}");
        }
        let mut bytes = mp3();
        let next = Frame::parse(&bytes).unwrap().length;
        set_bits(&mut bytes[next + 4..next + 36], 0, 9, 1);
        assert_eq!(inspect(&bytes), Some("audio/mpeg"));
        // Huffman table zero represents zero-valued pairs without consuming bits.
        let mut zero_pairs = mp3();
        set_bits(&mut zero_pairs[4..36], 20 + 12, 9, 1);
        assert_eq!(inspect(&zero_pairs), Some("audio/mpeg"));
    }
}
