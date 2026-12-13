use std::net::SocketAddr;

use mightywork_server::config::Settings;
use mightywork_server::db::Database;
use mightywork_server::{create_app, AppState};
use tracing_subscriber::EnvFilter;

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Shutdown signal received, draining connections...");
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();

    let settings = Settings::from_env();
    if settings.jwt_secret == "change-me" {
        tracing::warn!("JWT_SECRET is the default value. Set a strong secret in .env before deploying.");
    }

    let db = Database::open(&settings.data_dir).expect("failed to open SQLite database");
    let addr: SocketAddr = format!("{}:{}", settings.host, settings.port)
        .parse()
        .expect("invalid bind address");
    let state = AppState::new(settings, db);
    // MW-50: 반복 일감 백그라운드 스케줄러 (시작 15초 후 + 15분 간격 실행)
    {
        let sched_db = state.db.clone();
        let sched_events = state.events.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(15 * 60));
            loop {
                ticker.tick().await;
                let n = mightywork_server::services::automation::run_due_recurring_rules(&sched_db, &sched_events);
                if n > 0 {
                    tracing::info!("Recurring task scheduler created {n} task(s)");
                }
            }
        });
    }
    let events = state.events.clone();
    let app = create_app(state);

    tracing::info!("MightyWork Rust API listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            events.close_streams();
        })
        .await
        .expect("server error");
}
