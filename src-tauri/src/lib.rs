//! 田字格书写分析 — Tauri 后端
//!
//! 基于 tauri-plugin-sql 的 SQLite 会话归档。
//! 设计决策：
//! - 拼音（pinyin-pro）仅在前端构建期打包（vite 产物），Tauri 生产构建产物不含拼音相关外部网络请求。
//! - SQLite 通过 tauri-plugin-sql 访问：连接池由插件管理（tauri.conf.json plugins.sql.preload
//!   启动时连接 `sqlite:tianzige_writer.db` 并执行 session::migrations()），
//!   Rust 命令经插件公开的 `DbInstances` state 取 `DbPool::Sqlite` 池后用 sqlx 执行。
//!   数据库文件位于 app_config_dir（Windows: %APPDATA%/com.bailuai.tianzige/tianzige_writer.db）。
//! - 向后兼容：不改变 v1 既有命令语义（命令名、入参、返回类型与 lib.rs 既有声明一致：
//!   init_db/save_session/save_stroke/get_sessions/delete_session/get_session_strokes/get_session_metrics）。

mod session;

use session::{SaveSessionPayload, SessionQuery, StrokeRecord, WritingSession};

/// 初始化数据库（幂等建表 + 索引；preload 迁移的兜底校验路径）。
#[tauri::command]
async fn init_db(app: tauri::AppHandle) -> Result<(), String> {
    session::init_db(&app).await.map_err(|e| e.to_string())
}

/// 保存书写会话（批量 strokes 归档）。
///
/// 语义：接收前端 WritingSession JSON，写入 SQLite；
/// 会话行 upsert（session_id 空则生成 UUID v4），cells 内笔画快照式落库。
#[tauri::command]
async fn save_session(app: tauri::AppHandle, payload: serde_json::Value) -> Result<(), String> {
    let payload: SaveSessionPayload = serde_json::from_value(payload)
        .map_err(|e| format!("save_session 参数解析失败: {e}"))?;
    session::save_session(&app, &payload)
        .await
        .map_err(|e| e.to_string())
        .map(|_session_id| ())
}

/// 保存单笔（追加到指定会话；stroke_id 空则生成 UUID v4）。
#[tauri::command]
async fn save_stroke(app: tauri::AppHandle, payload: serde_json::Value) -> Result<(), String> {
    let stroke: StrokeRecord = serde_json::from_value(payload)
        .map_err(|e| format!("save_stroke 参数解析失败: {e}"))?;
    session::save_stroke(&app, &stroke)
        .await
        .map_err(|e| e.to_string())
}

/// 查询会话列表（支持分页）。
#[tauri::command]
async fn get_sessions(
    app: tauri::AppHandle,
    query: Option<SessionQuery>,
) -> Result<Vec<WritingSession>, String> {
    session::get_sessions(&app, query.unwrap_or_default())
        .await
        .map_err(|e| e.to_string())
}

/// 删除会话（按 session_id），返回被删除的会话行数。
#[tauri::command]
async fn delete_session(app: tauri::AppHandle, session_id: String) -> Result<u64, String> {
    session::delete_session(&app, &session_id)
        .await
        .map_err(|e| e.to_string())
}

/// 获取单个会话的完整 strokes。
#[tauri::command]
async fn get_session_strokes(
    app: tauri::AppHandle,
    session_id: String,
) -> Result<Vec<StrokeRecord>, String> {
    session::get_session_strokes(&app, &session_id)
        .await
        .map_err(|e| e.to_string())
}

/// 汇总会话统计（用于离线分析）。
#[tauri::command]
async fn get_session_metrics(app: tauri::AppHandle, session_id: String) -> Result<serde_json::Value, String> {
    session::get_session_metrics(&app, &session_id)
        .await
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // SQLite 连接池与迁移全部交给 tauri-plugin-sql：preload 在启动时
        // 连接 DB_URL（键必须与 session::DB_URL 一致）并跑 migrations()。
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations(session::DB_URL, session::migrations())
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            init_db,
            save_session,
            save_stroke,
            get_sessions,
            delete_session,
            get_session_strokes,
            get_session_metrics,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
