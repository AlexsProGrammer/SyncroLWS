//! Several statements in one SQLite transaction.
//!
//! The SQL plugin hands out connections from a pool, so a transaction cannot be
//! written from the UI with separate `execute` calls. This command opens one
//! connection of its own and waits while the pool is writing.

use std::path::Path;
use std::time::Duration;

use rusqlite::{types::Value, Connection, OpenFlags, TransactionBehavior};
use tauri::Manager;

use crate::commands::validate_uuid;

#[derive(serde::Deserialize)]
pub struct Statement {
    sql: String,
    #[serde(default)]
    params: Vec<serde_json::Value>,
}

/// The same mapping the SQL plugin uses for bound values.
fn to_value(json: &serde_json::Value) -> Value {
    match json {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Bool(b) => Value::Integer(i64::from(*b)),
        serde_json::Value::Number(n) => n
            .as_i64()
            .map_or_else(|| Value::Real(n.as_f64().unwrap_or(0.0)), Value::Integer),
        serde_json::Value::String(s) => Value::Text(s.clone()),
        other => Value::Text(other.to_string()),
    }
}

fn run_batch(db_path: &Path, statements: &[Statement]) -> rusqlite::Result<()> {
    // No CREATE flag: a wrong path must fail, not produce an empty database.
    let mut conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    // Immediate: take the write lock now, where the busy timeout applies.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for statement in statements {
        let params = statement.params.iter().map(to_value);
        tx.execute(&statement.sql, rusqlite::params_from_iter(params))?;
    }
    tx.commit()
}

/// Runs all statements on a workspace database, or none of them.
/// Frontend: `invoke('execute_batch', { profileId, workspaceId, statements })`
#[tauri::command]
pub async fn execute_batch(
    app: tauri::AppHandle,
    profile_id: String,
    workspace_id: String,
    statements: Vec<Statement>,
) -> Result<(), String> {
    validate_uuid(&profile_id)?;
    validate_uuid(&workspace_id)?;
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?
        .join("profiles")
        .join(&profile_id)
        .join("workspaces")
        .join(&workspace_id)
        .join("data.sqlite");

    tauri::async_runtime::spawn_blocking(move || {
        run_batch(&db_path, &statements).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("spawn_blocking failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePool};

    fn statement(sql: &str, id: i64) -> Statement {
        Statement {
            sql: sql.to_string(),
            params: vec![id.into()],
        }
    }

    const INSERT: &str = "INSERT INTO t (id) VALUES (?)";

    #[test]
    fn writes_all_statements_or_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.sqlite");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE t (id INTEGER PRIMARY KEY)")
            .unwrap();
        let count = || -> i64 {
            conn.query_row("SELECT COUNT(*) FROM t", [], |r| r.get(0))
                .unwrap()
        };

        assert!(run_batch(&path, &[statement(INSERT, 1), statement(INSERT, 1)]).is_err());
        assert_eq!(count(), 0);
        run_batch(&path, &[statement(INSERT, 1), statement(INSERT, 2)]).unwrap();
        assert_eq!(count(), 2);
    }

    /// The pool of the SQL plugin writes while batches run.
    #[test]
    fn works_next_to_the_plugin_pool() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.sqlite");
        tauri::async_runtime::block_on(async {
            let options = SqliteConnectOptions::new()
                .filename(&path)
                .create_if_missing(true);
            let pool = SqlitePool::connect_with(options).await.unwrap();
            sqlx::query("CREATE TABLE t (id INTEGER PRIMARY KEY)")
                .execute(&pool)
                .await
                .unwrap();

            let batch_path = path.clone();
            let batches = std::thread::spawn(move || {
                for i in 0..200 {
                    run_batch(&batch_path, &[statement(INSERT, i)]).unwrap();
                }
            });
            for i in 1000..1200_i64 {
                sqlx::query(INSERT).bind(i).execute(&pool).await.unwrap();
            }
            batches.join().unwrap();

            let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM t")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(count, 400);
        });
    }
}
