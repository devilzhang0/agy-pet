use std::f32::consts::PI;

const SAMPLE_RATE: u32 = 22_050;

#[cfg(target_os = "windows")]
mod win_audio {
    use std::ffi::c_void;
    use std::sync::Mutex;

    const SND_ASYNC: u32 = 0x0001;
    const SND_NODEFAULT: u32 = 0x0002;
    const SND_MEMORY: u32 = 0x0004;

    /// Keeps the active WAV buffer alive while WinMM plays it asynchronously.
    static ACTIVE_WAV: Mutex<Vec<u8>> = Mutex::new(Vec::new());

    #[link(name = "winmm", kind = "raw-dylib")]
    extern "system" {
        fn PlaySoundW(psz_sound: *const u16, hmod: *mut c_void, fdw_sound: u32) -> i32;
    }

    pub fn play_wav_async(wav: Vec<u8>) {
        let Ok(mut guard) = ACTIVE_WAV.lock() else {
            eprintln!("[Sound] Failed to lock audio buffer mutex");
            return;
        };
        unsafe {
            // Stop any in-flight async playback before replacing the backing buffer.
            PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0);
        }
        *guard = wav;
        let ptr = guard.as_ptr() as *const u16;
        let ok = unsafe {
            PlaySoundW(ptr, std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT)
        };
        if ok == 0 {
            eprintln!("[Sound] PlaySoundW returned failure");
        }
    }
}

#[cfg(target_os = "macos")]
mod mac_audio {
    use std::process::Command;
    use std::thread;

    pub fn play_wav_async(wav: Vec<u8>) {
        let path = std::env::temp_dir().join("agy-pet-chime.wav");
        if let Err(err) = std::fs::write(&path, wav) {
            eprintln!("[Sound] Failed to write temp chime WAV: {err}");
            return;
        }
        let _ = thread::Builder::new()
            .name("chime-afplay".to_string())
            .spawn(move || match Command::new("afplay").arg(&path).status() {
                Ok(status) if status.success() => {}
                Ok(status) => eprintln!("[Sound] afplay exited with {status}"),
                Err(err) => eprintln!("[Sound] Failed to spawn afplay: {err}"),
            });
    }
}

/// Synthesizes a gentle 8-bit chiptune PCM WAV chime and plays it asynchronously.
pub fn play_chime(kind: &str) {
    let notes: &[(f32, u32)] = match kind {
        "pomodoro_done" => &[(783.99, 115), (659.25, 115), (1046.50, 180)],
        "wellness" => &[(440.00, 105), (523.25, 105), (659.25, 160)],
        _ => &[(523.25, 75), (659.25, 75), (783.99, 80), (1046.50, 140)],
    };
    let wav = build_chiptune_wav(notes);
    #[cfg(target_os = "windows")]
    win_audio::play_wav_async(wav);
    #[cfg(target_os = "macos")]
    mac_audio::play_wav_async(wav);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = wav;
}

fn build_chiptune_wav(notes: &[(f32, u32)]) -> Vec<u8> {
    let mut pcm: Vec<i16> = Vec::new();
    for &(freq, duration_ms) in notes {
        append_note_samples(&mut pcm, freq, duration_ms);
    }
    encode_wav_pcm16(&pcm)
}

fn append_note_samples(out: &mut Vec<i16>, freq: f32, duration_ms: u32) {
    let count = ((SAMPLE_RATE as u64 * duration_ms as u64) / 1000) as usize;
    let attack = (count / 10).max(1);
    let release = (count / 3).max(1);
    for i in 0..count {
        let t = i as f32 / SAMPLE_RATE as f32;
        let phase = (t * freq * 2.0 * PI).sin();
        // Softened square + sine blend for a warm 8-bit chiptune timbre.
        let wave = 0.55 * phase.signum() * phase.abs().sqrt() + 0.45 * phase;
        let env = if i < attack {
            i as f32 / attack as f32
        } else if i + release >= count {
            (count - i) as f32 / release as f32
        } else {
            1.0
        };
        let sample = (wave * env * 0.22 * i16::MAX as f32) as i16;
        out.push(sample);
    }
}

fn encode_wav_pcm16(samples: &[i16]) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
    buf.extend_from_slice(&1u16.to_le_bytes()); // Mono
    buf.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    buf.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes()); // Byte rate
    buf.extend_from_slice(&2u16.to_le_bytes()); // Block align
    buf.extend_from_slice(&16u16.to_le_bytes()); // Bits per sample
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        buf.extend_from_slice(&s.to_le_bytes());
    }
    buf
}
