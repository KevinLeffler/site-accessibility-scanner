// Every command of the app is listed here, so that each one needs a permission.
// capabilities/default.json gives those permissions to the app's own window ("main")
// and to nothing else. Without this list, any page from the app's own address could
// call every command, whatever window or frame it was shown in: a website in the
// sign-in window could put the app's page in a frame and reach them that way.
//
// A NEW COMMAND MUST BE ADDED IN THREE PLACES: generate_handler! in main.rs, this
// list, and "allow-<name-with-dashes>" in capabilities/default.json. If it is missing
// here or there, the app refuses the command when it runs.
const COMMANDS: &[&str] = &[
    "fetch_page",
    "check_links",
    "fetch_text",
    "fetch_bytes",
    "set_speed",
    "speed_status",
    "keep_awake",
    "report_index",
    "report_save",
    "report_load",
    "report_delete",
    "checkpoint_save",
    "checkpoint_load",
    "checkpoint_clear",
    "data_folder",
    "open_folder",
    "open_url",
    "save_text_as",
    "open_text_file",
    "save_files_to_folder",
    "email_settings_load",
    "email_settings_save",
    "email_send",
    "webhook_send",
    "schedule_create",
    "schedule_list",
    "schedule_delete",
    "schedule_run_now",
    "launch_job",
    "write_outputs",
    "log_line",
    "quit",
    "signin_open",
    "signin_done",
    "signin_cancel",
    "signin_list",
    "signin_forget",
    "signin_use",
    "signin_shown",
    "tool_check",
    "tool_cancel",
    "browser_site",
    "browser_person_open",
    "browser_person_done",
    "agent_settings_load",
    "agent_settings_save",
    "agent_info",
    "agent_pick_folder",
    "agent_hand_off",
    "claude_open",
    "claude_info",
    "mcp_next",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS))).expect("tauri build")
}
