// Full daemon protocol schema; some fields are deserialized for forward-compatible milestones.
#![allow(dead_code)]

use serde::{Deserialize, Serialize};

pub const DEFAULT_DAEMON_PORT: u16 = 19820;

/// Resolves the local daemon HTTP port from `AGY_PET_PORT`, falling back to 19820.
pub fn resolve_daemon_port() -> u16 {
    std::env::var("AGY_PET_PORT")
        .ok()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .filter(|&port| port > 0)
        .unwrap_or(DEFAULT_DAEMON_PORT)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PetPackInfo {
    pub id: String,
    pub display_name: String,
    pub description: String,
    pub spritesheet_path: String,
    pub sprite_version_number: u8,
    pub source: String,
    pub directory_path: String,
    pub sprite_url: String,
}

impl Default for PetPackInfo {
    fn default() -> Self {
        Self {
            id: String::new(),
            display_name: String::new(),
            description: String::new(),
            spritesheet_path: String::new(),
            sprite_version_number: 1,
            source: String::new(),
            directory_path: String::new(),
            sprite_url: String::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PomodoroStatus {
    pub active: bool,
    pub total_sec: u32,
    pub remaining_sec: u32,
    pub continuous_active_minutes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PetProfileData {
    pub active_pet_id: String,
    pub persona: Option<String>,
    pub exp: u64,
    pub level: u32,
    pub total_tools_run: u64,
    pub total_tasks_completed: u64,
    pub muted_bubbles: bool,
    pub pinned_position: bool,
    pub saved_x: Option<f64>,
    pub saved_y: Option<f64>,
    pub scale_preset: f64,
    pub gravity_enabled: bool,
    pub auto_hide_fullscreen: bool,
    pub sound_enabled: bool,
    pub titlebar_perch_enabled: bool,
    pub wellness_reminder_enabled: bool,
    pub pomodoro_minutes: u32,
    pub sedentary_minutes: u32,
}

impl Default for PetProfileData {
    fn default() -> Self {
        Self {
            active_pet_id: String::new(),
            persona: None,
            exp: 0,
            level: 1,
            total_tools_run: 0,
            total_tasks_completed: 0,
            muted_bubbles: false,
            pinned_position: false,
            saved_x: None,
            saved_y: None,
            scale_preset: 1.0,
            gravity_enabled: true,
            auto_hide_fullscreen: true,
            sound_enabled: true,
            titlebar_perch_enabled: true,
            wellness_reminder_enabled: true,
            pomodoro_minutes: 25,
            sedentary_minutes: 60,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ActiveCloneInfo {
    pub clone_id: String,
    pub slot_index: u8,
    pub label: String,
    pub state: String,
    pub state_row: u32,
    pub merging: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PetRuntimeSnapshot {
    pub active_pet: PetPackInfo,
    pub available_pets: Vec<PetPackInfo>,
    pub state: String,
    pub state_row: u32,
    pub bubble_text: String,
    pub actionable_bubble: bool,
    pub sound_cue_seq: u64,
    pub sound_cue_kind: Option<String>,
    pub pomodoro: Option<PomodoroStatus>,
    pub active_clones: Vec<ActiveCloneInfo>,
    pub updated_at: u64,
    pub profile: PetProfileData,
}
