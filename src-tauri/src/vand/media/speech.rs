//! Offline text-to-speech on the media blocking thread.

use super::Result;

const MAX_TEXT_CHARS: usize = 1_000;
const UNAVAILABLE: &str = "media_speech_unavailable";

#[derive(serde::Serialize)]
pub struct Voice {
    pub id: String,
    pub name: String,
    pub lang: String,
}

pub(super) fn voices() -> Result<Vec<Voice>> {
    platform::voices()
}

pub(super) fn render(text: &str, voice: &str, rate: f64) -> Result<Vec<u8>> {
    validate_request(text, rate)?;
    platform::render(text, voice, rate)
}

fn validate_request(text: &str, rate: f64) -> Result<()> {
    if !(0.5..=2.0).contains(&rate)
        || text.chars().nth(MAX_TEXT_CHARS).is_some()
        || text.trim().is_empty()
        || text.contains('\0')
    {
        return Err("media_invalid_request");
    }
    Ok(())
}

#[cfg(any(windows, test))]
mod wav {
    use super::Result;

    pub(super) const FAILED: &str = "media_speech_failed";
    const MAX_BYTES: u32 = 20 * 1024 * 1024;
    // KSDATAFORMAT_SUBTYPE_PCM, in the byte order of a WAV format chunk.
    const PCM_SUBFORMAT: [u8; 16] = [1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113];

    pub(super) fn stream_len(size: u64) -> Result<u32> {
        if size > u64::from(MAX_BYTES) {
            return Err("media_too_large");
        }
        if size < 44 {
            return Err(FAILED);
        }
        Ok(size as u32)
    }

    pub(super) fn validate(bytes: &[u8]) -> Result<()> {
        let (riff, mut chunks) = bytes.split_first_chunk::<12>().ok_or(FAILED)?;
        let riff_len = u32::from_le_bytes([riff[4], riff[5], riff[6], riff[7]]) as usize;
        if &riff[..4] != b"RIFF" || &riff[8..] != b"WAVE" || riff_len != bytes.len() - 8 {
            return Err(FAILED);
        }

        let mut frame_size = None;
        let mut has_samples = false;
        while let Some((header, body)) = chunks.split_first_chunk::<8>() {
            let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
            let (data, tail) = body.split_at_checked(len).ok_or(FAILED)?;
            chunks = tail.get((len % 2)..).ok_or(FAILED)?;
            match &header[..4] {
                b"fmt " if frame_size.is_none() => frame_size = Some(pcm_frame_size(data)?),
                b"data" if !has_samples => {
                    if data.is_empty() || data.len() % frame_size.ok_or(FAILED)? != 0 {
                        return Err(FAILED);
                    }
                    has_samples = true;
                }
                b"fmt " | b"data" => return Err(FAILED),
                _ => {}
            }
        }
        if !chunks.is_empty() || !has_samples {
            return Err(FAILED);
        }
        Ok(())
    }

    fn pcm_frame_size(format: &[u8]) -> Result<usize> {
        let (fmt, extra) = format.split_first_chunk::<16>().ok_or(FAILED)?;
        let tag = u16::from_le_bytes([fmt[0], fmt[1]]);
        let bits = u16::from_le_bytes([fmt[14], fmt[15]]);
        match tag {
            1 => {}
            0xfffe => {
                let (ext, _) = extra.split_first_chunk::<24>().ok_or(FAILED)?;
                let extra_len = usize::from(u16::from_le_bytes([ext[0], ext[1]]));
                let valid_bits = u16::from_le_bytes([ext[2], ext[3]]);
                if extra_len < 22
                    || extra_len > extra.len() - 2
                    || !(1..=bits).contains(&valid_bits)
                    || ext[8..] != PCM_SUBFORMAT
                {
                    return Err(FAILED);
                }
            }
            _ => return Err(FAILED),
        }

        let channels = u16::from_le_bytes([fmt[2], fmt[3]]);
        let sample_rate = u32::from_le_bytes([fmt[4], fmt[5], fmt[6], fmt[7]]);
        let byte_rate = u32::from_le_bytes([fmt[8], fmt[9], fmt[10], fmt[11]]);
        let frame_size = u16::from_le_bytes([fmt[12], fmt[13]]);
        if !matches!(bits, 8 | 16 | 24 | 32)
            || frame_size == 0
            || sample_rate == 0
            || channels.checked_mul(bits / 8) != Some(frame_size)
            || sample_rate.checked_mul(u32::from(frame_size)) != Some(byte_rate)
        {
            return Err(FAILED);
        }
        Ok(usize::from(frame_size))
    }
}

#[cfg(windows)]
mod platform {
    use super::{wav, Result, Voice, UNAVAILABLE};
    use windows::core::HSTRING;
    use windows::Media::SpeechSynthesis::{SpeechSynthesizer, VoiceInformation};
    use windows::Storage::Streams::DataReader;
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

    struct Apartment;

    impl Apartment {
        fn enter() -> Result<Self> {
            // The synchronous WinRT waits below run in the blocking thread's MTA.
            unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| UNAVAILABLE)?;
            Ok(Self)
        }
    }

    impl Drop for Apartment {
        fn drop(&mut self) {
            // Every successful RoInitialize is balanced on the same thread.
            unsafe { RoUninitialize() };
        }
    }

    fn installed_voices() -> Result<impl Iterator<Item = Result<VoiceInformation>>> {
        let voices = SpeechSynthesizer::AllVoices().map_err(|_| UNAVAILABLE)?;
        let count = voices.Size().map_err(|_| UNAVAILABLE)?;
        Ok((0..count).map(move |index| voices.GetAt(index).map_err(|_| UNAVAILABLE)))
    }

    pub(super) fn voices() -> Result<Vec<Voice>> {
        let _apartment = Apartment::enter()?;
        installed_voices()?
            .map(|info| {
                let info = info?;
                Ok(Voice {
                    id: info.Id().map_err(|_| UNAVAILABLE)?.to_string_lossy(),
                    name: info
                        .DisplayName()
                        .map_err(|_| UNAVAILABLE)?
                        .to_string_lossy(),
                    lang: info.Language().map_err(|_| UNAVAILABLE)?.to_string_lossy(),
                })
            })
            .collect()
    }

    fn select_voice(synthesizer: &SpeechSynthesizer, voice: &str) -> Result<()> {
        for info in installed_voices()? {
            let info = info?;
            if info.Id().map_err(|_| UNAVAILABLE)?.to_string_lossy() == voice {
                return synthesizer.SetVoice(&info).map_err(|_| wav::FAILED);
            }
        }
        Err("media_speech_voice_not_found")
    }

    pub(super) fn render(text: &str, voice: &str, rate: f64) -> Result<Vec<u8>> {
        let _apartment = Apartment::enter()?;
        let synthesizer = SpeechSynthesizer::new().map_err(|_| UNAVAILABLE)?;
        if !voice.is_empty() {
            select_voice(&synthesizer, voice)?;
        }
        synthesizer
            .Options()
            .and_then(|options| options.SetSpeakingRate(rate))
            .map_err(|_| wav::FAILED)?;

        let stream = synthesizer
            .SynthesizeTextToStreamAsync(&HSTRING::from(text))
            .and_then(|operation| operation.get())
            .map_err(|_| wav::FAILED)?;
        let size = wav::stream_len(stream.Size().map_err(|_| wav::FAILED)?)?;
        let input = stream.GetInputStreamAt(0).map_err(|_| wav::FAILED)?;
        let reader = DataReader::CreateDataReader(&input).map_err(|_| wav::FAILED)?;
        let mut bytes = vec![0; size as usize];
        let mut rest = bytes.as_mut_slice();
        while !rest.is_empty() {
            let requested = rest.len().min(64 * 1024) as u32;
            let loaded = reader
                .LoadAsync(requested)
                .and_then(|operation| operation.get())
                .map_err(|_| wav::FAILED)?;
            if loaded == 0 || loaded > requested {
                return Err(wav::FAILED);
            }
            let (buffer, tail) = rest.split_at_mut(loaded as usize);
            reader.ReadBytes(buffer).map_err(|_| wav::FAILED)?;
            rest = tail;
        }
        wav::validate(&bytes)?;
        Ok(bytes)
    }
}

#[cfg(not(windows))]
mod platform {
    use super::{Result, Voice, UNAVAILABLE};

    pub(super) fn voices() -> Result<Vec<Voice>> {
        Err(UNAVAILABLE)
    }

    pub(super) fn render(_text: &str, _voice: &str, _rate: f64) -> Result<Vec<u8>> {
        Err(UNAVAILABLE)
    }
}

#[cfg(test)]
mod tests {
    use super::{render, validate_request, wav};

    #[test]
    fn counts_unicode_scalars_and_keeps_both_rate_limits() {
        let text = "中😀".repeat(500);
        assert_eq!(validate_request(&text, 0.5), Ok(()));
        assert_eq!(validate_request(&text, 2.0), Ok(()));
        assert_eq!(
            render(&(text + "文"), "", 1.0),
            Err("media_invalid_request")
        );
    }

    #[test]
    fn rejects_bad_input_before_calling_the_system() {
        for rate in [0.49, 2.01, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(render("中文", "", rate), Err("media_invalid_request"));
        }
        for text in ["", " \n　", "中\0文"] {
            assert_eq!(render(text, "", 1.0), Err("media_invalid_request"));
        }
    }

    #[test]
    fn checks_stream_size_before_buffering() {
        let limit = 20 * 1024 * 1024;
        assert_eq!(wav::stream_len(limit), Ok(limit as u32));
        assert_eq!(wav::stream_len(limit + 1), Err("media_too_large"));
        assert_eq!(wav::stream_len(u64::MAX), Err("media_too_large"));
        assert_eq!(wav::stream_len(43), Err(wav::FAILED));
    }

    // In-memory test fixture, never played or written to a file.
    const WAV: &[u8] = b"RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x04\0\0\0\0\0\0\0";

    #[test]
    fn accepts_pcm_with_padded_metadata() {
        assert_eq!(wav::validate(WAV), Ok(()));
        let mut bytes = WAV.to_vec();
        bytes.splice(36..36, *b"JUNK\x01\0\0\0x\0");
        bytes[4] += 10;
        assert_eq!(wav::validate(&bytes), Ok(()));
    }

    #[test]
    fn rejects_truncated_or_non_pcm_wav() {
        for end in 0..WAV.len() {
            assert_eq!(wav::validate(&WAV[..end]), Err(wav::FAILED));
        }
        let mut bytes = WAV.to_vec();
        bytes[20] = 3; // IEEE float format tag.
        assert_eq!(wav::validate(&bytes), Err(wav::FAILED));

        let mut bytes = WAV.to_vec();
        bytes[40] = 3; // Incomplete sample frame, followed by one pad byte.
        assert_eq!(wav::validate(&bytes), Err(wav::FAILED));

        let mut bytes = WAV.to_vec();
        bytes[40..44].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(wav::validate(&bytes), Err(wav::FAILED));
    }
}
