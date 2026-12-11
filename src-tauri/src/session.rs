//! 会话与 SQLite 持久化层（基于 tauri-plugin-sql）。
//!
//! ## 实现方式（tauri-plugin-sql 2.6.0 实测源码，非文档猜测）
//!
//! 1. 连接池由插件管理：`tauri.conf.json` 中 `plugins.sql.preload = ["sqlite:tianzige_writer.db"]`，
//!    插件 setup 时连接该库（文件落在 app_config_dir，即
//!    `%APPDATA%/<identifier>/tianzige_writer.db`，见插件 wrapper.rs `path_mapper`），
//!    并执行本模块 `migrations()` 注册的迁移（见插件 lib.rs `Builder::build` setup 分支）。
//! 2. 插件公开 managed state `DbInstances(pub RwLock<HashMap<String, DbPool>>)`
//!    （插件 lib.rs 明确注释：Rust 代码可用 `Manager::state` 取池执行自己的查询）。
//!    `DbPool::Sqlite(sqlx::Pool<Sqlite>)` 是公开枚举变体，字段可直接取出。
//!    插件自身的 `DbPool::execute/select` 是 `pub(crate)`，因此 Rust 命令的正确通道是：
//!    取出 `Pool<Sqlite>` 后直接用 sqlx 执行（与插件同一连接池实例、同一 sqlx 版本）。
//! 3. 数据库键（`DB_URL`）必须与 preload 配置字符串完全一致，否则取不到池。
//!
//! ## 表结构
//!
//! - writing_sessions：会话主表
//!   （session_id, title, text, char_count, total_duration_ms, created_at, updated_at, meta_json）
//!   其中 title/char_count/meta_json 为 v1 既有命令（lib.rs 既有声明）保留字段；
//!   text/total_duration_ms 对齐 PRD-v2 第 8 节 WritingSession 数据模型。
//! - writing_strokes：笔画表
//!   （stroke_id, session_id, char_index, stroke_index, points_json, created_at）
//!   points_json 保存 v1 Stroke 结构原样 JSON（{id, points, startTime, endTime, erased}）。

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};
use tauri::Manager;
use tauri_plugin_sql::{DbInstances, DbPool, Migration, MigrationKind};
use uuid::Uuid;

/// 与 tauri.conf.json `plugins.sql.preload` 完全一致的连接串（DbInstances 的键）。
pub const DB_URL: &str = "sqlite:tianzige_writer.db";

pub const DDL_SESSIONS: &str =
    "CREATE TABLE IF NOT EXISTS writing_sessions (
        session_id        TEXT PRIMARY KEY,
        title             TEXT,
        text              TEXT NOT NULL DEFAULT '',
        char_count        INTEGER NOT NULL DEFAULT 0,
        total_duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL,
        meta_json         TEXT
    )";

pub const DDL_STROKES: &str =
    "CREATE TABLE IF NOT EXISTS writing_strokes (
        stroke_id    TEXT PRIMARY KEY,
        session_id   TEXT NOT NULL,
        char_index   INTEGER NOT NULL DEFAULT 0,
        stroke_index INTEGER NOT NULL DEFAULT 0,
        points_json  TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES writing_sessions(session_id)
    )";

pub const DDL_IDX_STROKES: &str =
    "CREATE INDEX IF NOT EXISTS idx_writing_strokes_session
        ON writing_strokes(session_id, char_index, stroke_index)";

pub const DDL_IDX_SESSIONS: &str =
    "CREATE INDEX IF NOT EXISTS idx_writing_sessions_updated
        ON writing_sessions(updated_at DESC)";

/// 插件启动迁移（preload 时由 tauri-plugin-sql 的 Migrator 执行，幂等）。
/// 每条 Migration 单语句，避免依赖 sqlx 多语句执行行为。
pub fn migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "create writing_sessions",
            sql: DDL_SESSIONS,
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "create writing_strokes",
            sql: DDL_STROKES,
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "index writing_strokes by session",
            sql: DDL_IDX_STROKES,
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "index writing_sessions by updated_at",
            sql: DDL_IDX_SESSIONS,
            kind: MigrationKind::Up,
        },
    ]
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// 从插件管理的 DbInstances 中取出 SQLite 连接池。
///
/// 池在插件 setup（preload）阶段已建立；若配置缺失则返回可读错误，
/// 不再自行 open 第二个连接（避免与插件池竞争同一文件）。
async fn sqlite_pool(app: &tauri::AppHandle) -> Result<SqlitePool> {
    let instances = app.state::<DbInstances>();
    let guard = instances.0.read().await;
    match guard.get(DB_URL) {
        // 本 crate 只启用 sqlite 特性，DbPool 仅含 Sqlite 变体
        Some(DbPool::Sqlite(pool)) => Ok(pool.clone()),
        None => Err(format!(
            "数据库尚未预加载（{DB_URL}）：请检查 tauri.conf.json 的 plugins.sql.preload 配置"
        )
        .into()),
    }
}

/// 会话主表记录（get_sessions / get_session_metrics 返回结构）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WritingSession {
    pub session_id: String,
    pub title: Option<String>,
    /// 范字全文（PRD-v2 第 8 节 WritingSession.text）
    #[serde(default)]
    pub text: String,
    /// 格数；v1 既有字段保留
    pub char_count: i32,
    /// 各格 totalWriting 之和（毫秒）
    #[serde(default)]
    pub total_duration_ms: i64,
    pub created_at: String,
    pub updated_at: String,
    /// v1 既有字段保留：任意扩展 JSON
    pub meta_json: Option<Value>,
}

/// 会话查询参数（get_sessions 入参，支持分页）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SessionQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// 单笔记录（save_stroke / get_session_strokes）。
/// 反序列化同时接受 snake_case 与前端习惯的 camelCase。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StrokeRecord {
    #[serde(default, alias = "strokeId")]
    pub stroke_id: String,
    #[serde(default, alias = "sessionId")]
    pub session_id: String,
    #[serde(default, alias = "charIndex")]
    pub char_index: i32,
    #[serde(default, alias = "strokeIndex")]
    pub stroke_index: i32,
    #[serde(default, alias = "pointsJson")]
    pub points_json: Value,
    #[serde(default, alias = "createdAt")]
    pub created_at: String,
}

/// save_session 入参：对齐 PRD-v2 第 8 节 WritingSession（前端 src/types/writing.ts），
/// 同时兼容 v1 既有的 snake_case 字段名（title/char_count/meta_json/created_at）。
/// createdAt 允许字符串（RFC3339）或数字（epoch 毫秒，前端写法）。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct SaveSessionPayload {
    #[serde(default, alias = "sessionId")]
    pub session_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default, alias = "createdAt")]
    pub created_at: Option<Value>,
    #[serde(default, alias = "totalDurationMs")]
    pub total_duration_ms: Option<i64>,
    /// v1 既有字段：显式给定时优先生效，否则取 cells.len()
    #[serde(default)]
    pub char_count: Option<i32>,
    #[serde(default)]
    pub cells: Vec<SessionCellPayload>,
    #[serde(default, alias = "metaJson")]
    pub meta_json: Option<Value>,
}

/// save_session 入参中的单格（PRD 第 8 节 SessionCell 的可持久化子集）。
/// metrics 保留 v1 getMetrics 完整 JSON（含 strokes 数组），不做有损拆解。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct SessionCellPayload {
    #[serde(default)]
    pub index: i32,
    /// P0 只按 index 归档笔画；格内范字/状态留待 P1 字库评分接入时消费
    #[serde(default, rename = "char")]
    #[allow(dead_code)]
    pub cell_char: String,
    #[serde(default)]
    #[allow(dead_code)]
    pub status: Option<String>,
    #[serde(default)]
    pub metrics: Option<Value>,
}

/// 时间戳归一化：数字按 epoch 毫秒转 RFC3339，字符串原样，缺失/非法取当前时间。
fn normalize_timestamp(value: Option<&Value>) -> String {
    match value {
        Some(Value::Number(n)) => n
            .as_i64()
            .and_then(chrono::DateTime::from_timestamp_millis)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_else(|| Utc::now().to_rfc3339()),
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        _ => Utc::now().to_rfc3339(),
    }
}

/// 初始化数据库（幂等建表 + 索引）。
///
/// 正常路径下插件 preload 已跑完 `migrations()`，此命令仅做兜底校验与补建：
/// 即使 preload 配置缺失导致迁移未跑（此时 sqlite_pool 会报错），命令语义仍是"确保库表就绪"。
pub async fn init_db(app: &tauri::AppHandle) -> Result<()> {
    let pool = sqlite_pool(app).await?;
    for ddl in [DDL_SESSIONS, DDL_STROKES, DDL_IDX_STROKES, DDL_IDX_SESSIONS] {
        sqlx::query(ddl).execute(&pool).await?;
    }
    Ok(())
}

/// 保存书写会话（批量 strokes 归档）。
///
/// 语义（保持 lib.rs 既有声明）：
/// - 接收前端 WritingSession JSON，写入 SQLite；
/// - session_id 为空时生成 UUID v4（TC-D-03 全局唯一要求）；
/// - 会话行 INSERT ... ON CONFLICT DO UPDATE（updated_at 恒为服务器当前时间）；
/// - cells[].metrics.strokes[] 逐笔以稳定主键 `{session_id}:{char_index}:{i}` 落库，
///   归档前清空该会话既有笔画（快照语义，重复归档不残留）。
/// 返回实际落库使用的 session_id。
pub async fn save_session(
    app: &tauri::AppHandle,
    payload: &SaveSessionPayload,
) -> Result<String> {
    let pool = sqlite_pool(app).await?;

    let session_id = if payload.session_id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        payload.session_id.clone()
    };
    let now = Utc::now().to_rfc3339();
    let created_at = normalize_timestamp(payload.created_at.as_ref());
    let char_count = payload.char_count.unwrap_or_else(|| payload.cells.len() as i32);
    let total_duration_ms = payload.total_duration_ms.unwrap_or(0);
    let meta_json = payload.meta_json.as_ref().map(|v| v.to_string());

    let mut tx = pool.begin().await?;

    sqlx::query(
        r#"
        INSERT INTO writing_sessions
            (session_id, title, text, char_count, total_duration_ms, created_at, updated_at, meta_json)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        ON CONFLICT(session_id) DO UPDATE SET
            title = excluded.title,
            text = excluded.text,
            char_count = excluded.char_count,
            total_duration_ms = excluded.total_duration_ms,
            updated_at = excluded.updated_at,
            meta_json = excluded.meta_json
        "#,
    )
    .bind(&session_id)
    .bind(&payload.title)
    .bind(&payload.text)
    .bind(char_count)
    .bind(total_duration_ms)
    .bind(&created_at)
    .bind(&now)
    .bind(&meta_json)
    .execute(&mut *tx)
    .await?;

    // 快照归档：先清空该会话旧笔画，再写入本次 cells 中的全部笔画
    sqlx::query("DELETE FROM writing_strokes WHERE session_id = ?1")
        .bind(&session_id)
        .execute(&mut *tx)
        .await?;

    let mut archived = 0usize;
    for cell in &payload.cells {
        let strokes = cell
            .metrics
            .as_ref()
            .and_then(|m| m.get("strokes"))
            .and_then(Value::as_array);
        if let Some(strokes) = strokes {
            for (i, stroke) in strokes.iter().enumerate() {
                // 稳定主键：同一会话同一格同一序号的笔恒同 ID，重复归档幂等
                let stroke_id = format!("{session_id}:{}:{i}", cell.index);
                let stroke_created = normalize_timestamp(stroke.get("startTime"));
                sqlx::query(
                    r#"
                    INSERT OR REPLACE INTO writing_strokes
                        (stroke_id, session_id, char_index, stroke_index, points_json, created_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                    "#,
                )
                .bind(&stroke_id)
                .bind(&session_id)
                .bind(cell.index)
                .bind(i as i32)
                .bind(stroke.to_string())
                .bind(&stroke_created)
                .execute(&mut *tx)
                .await?;
                archived += 1;
            }
        }
    }

    tx.commit().await?;
    eprintln!("[session] save_session {session_id}: cells={} strokes_archived={archived}", payload.cells.len());
    Ok(session_id)
}

/// 保存单笔（追加到指定会话）。
///
/// 语义（保持 lib.rs 既有声明）：stroke_id 为空时生成 UUID v4。
/// 改进点：使用 INSERT OR REPLACE 保证重复投递幂等；父会话不存在时补占位行，
/// 避免外键约束下直接失败。
pub async fn save_stroke(app: &tauri::AppHandle, stroke: &StrokeRecord) -> Result<()> {
    let pool = sqlite_pool(app).await?;

    if stroke.session_id.is_empty() {
        return Err("save_stroke: session_id 不能为空".into());
    }
    let stroke_id = if stroke.stroke_id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        stroke.stroke_id.clone()
    };
    let created_at = if stroke.created_at.is_empty() {
        Utc::now().to_rfc3339()
    } else {
        stroke.created_at.clone()
    };

    // 外键安全：父会话缺失时补占位行（会话级字段后续由 save_session 补全）
    sqlx::query(
        r#"
        INSERT OR IGNORE INTO writing_sessions
            (session_id, title, text, char_count, total_duration_ms, created_at, updated_at, meta_json)
        VALUES (?1, NULL, '', 0, 0, ?2, ?2, NULL)
        "#,
    )
    .bind(&stroke.session_id)
    .bind(&created_at)
    .execute(&pool)
    .await?;

    sqlx::query(
        r#"
        INSERT OR REPLACE INTO writing_strokes
            (stroke_id, session_id, char_index, stroke_index, points_json, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        "#,
    )
    .bind(&stroke_id)
    .bind(&stroke.session_id)
    .bind(stroke.char_index)
    .bind(stroke.stroke_index)
    .bind(stroke.points_json.to_string())
    .bind(&created_at)
    .execute(&pool)
    .await?;

    Ok(())
}

/// 查询会话列表（支持分页，按 updated_at 倒序）。
pub async fn get_sessions(app: &tauri::AppHandle, query: SessionQuery) -> Result<Vec<WritingSession>> {
    let pool = sqlite_pool(app).await?;

    let limit = query.limit.unwrap_or(50).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).max(0);

    let rows = sqlx::query(
        r#"
        SELECT session_id, title, text, char_count, total_duration_ms, created_at, updated_at, meta_json
        FROM writing_sessions
        ORDER BY updated_at DESC
        LIMIT ?1 OFFSET ?2
        "#,
    )
    .bind(limit)
    .bind(offset)
    .fetch_all(&pool)
    .await?;

    let mut sessions = Vec::with_capacity(rows.len());
    for row in rows {
        let meta_json: Option<String> = row.try_get("meta_json")?;
        sessions.push(WritingSession {
            session_id: row.try_get("session_id")?,
            title: row.try_get("title")?,
            text: row.try_get("text")?,
            char_count: row.try_get("char_count")?,
            total_duration_ms: row.try_get("total_duration_ms")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
            meta_json: meta_json.and_then(|s| serde_json::from_str(&s).ok()),
        });
    }
    Ok(sessions)
}

/// 删除会话（按 session_id）。返回被删除的会话行数（保持 v1 既有声明）。
/// 子笔画先删：无论 SQLite 外键开关状态如何都不留孤儿行。
pub async fn delete_session(app: &tauri::AppHandle, session_id: &str) -> Result<u64> {
    let pool = sqlite_pool(app).await?;

    let mut tx = pool.begin().await?;
    let strokes = sqlx::query("DELETE FROM writing_strokes WHERE session_id = ?1")
        .bind(session_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    let sessions = sqlx::query("DELETE FROM writing_sessions WHERE session_id = ?1")
        .bind(session_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;

    eprintln!("[session] delete_session {session_id}: sessions={sessions} strokes={strokes}");
    Ok(sessions)
}

/// 获取单个会话的完整 strokes（按 char_index、stroke_index 升序）。
pub async fn get_session_strokes(
    app: &tauri::AppHandle,
    session_id: &str,
) -> Result<Vec<StrokeRecord>> {
    let pool = sqlite_pool(app).await?;

    let rows = sqlx::query(
        r#"
        SELECT stroke_id, session_id, char_index, stroke_index, points_json, created_at
        FROM writing_strokes
        WHERE session_id = ?1
        ORDER BY char_index ASC, stroke_index ASC
        "#,
    )
    .bind(session_id)
    .fetch_all(&pool)
    .await?;

    let mut strokes = Vec::with_capacity(rows.len());
    for row in rows {
        let points_raw: String = row.try_get("points_json")?;
        strokes.push(StrokeRecord {
            stroke_id: row.try_get("stroke_id")?,
            session_id: row.try_get("session_id")?,
            char_index: row.try_get("char_index")?,
            stroke_index: row.try_get("stroke_index")?,
            // 损坏行降级为字符串保留原始内容，不丢数据
            points_json: serde_json::from_str(&points_raw).unwrap_or(Value::String(points_raw)),
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(strokes)
}

/// 汇总会话统计（用于离线分析）。
/// 返回结构保持 v1 既有声明：session / stroke_count / char_count / created_at / updated_at。
pub async fn get_session_metrics(app: &tauri::AppHandle, session_id: &str) -> Result<Value> {
    let pool = sqlite_pool(app).await?;

    let row = sqlx::query(
        r#"
        SELECT session_id, title, text, char_count, total_duration_ms, created_at, updated_at, meta_json
        FROM writing_sessions
        WHERE session_id = ?1
        "#,
    )
    .bind(session_id)
    .fetch_optional(&pool)
    .await?;

    let session = match row {
        Some(row) => {
            let meta_json: Option<String> = row.try_get("meta_json")?;
            Some(WritingSession {
                session_id: row.try_get("session_id")?,
                title: row.try_get("title")?,
                text: row.try_get("text")?,
                char_count: row.try_get("char_count")?,
                total_duration_ms: row.try_get("total_duration_ms")?,
                created_at: row.try_get("created_at")?,
                updated_at: row.try_get("updated_at")?,
                meta_json: meta_json.and_then(|s| serde_json::from_str(&s).ok()),
            })
        }
        None => None,
    };

    let stroke_count = get_session_strokes(app, session_id).await?.len();

    let metrics = serde_json::json!({
        "session": session,
        "stroke_count": stroke_count,
        "char_count": session.as_ref().map(|s| s.char_count).unwrap_or(0),
        "created_at": session.as_ref().map(|s| s.created_at.clone()),
        "updated_at": session.as_ref().map(|s| s.updated_at.clone()),
    });

    Ok(metrics)
}
