use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use futures_util::{Stream, StreamExt};
use serde_json::Value;
use tokio::sync::{broadcast, watch};

use crate::db::Database;

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<i64>,
    closing: watch::Sender<bool>,
    latest_seq: Arc<AtomicI64>,
}

impl EventBus {
    pub fn new() -> Self {
        Self::with_seq(0)
    }

    pub fn with_seq(initial_seq: i64) -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            tx,
            closing: watch::channel(false).0,
            latest_seq: Arc::new(AtomicI64::new(initial_seq.max(0))),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<i64> {
        self.tx.subscribe()
    }

    pub fn close_streams(&self) {
        self.closing.send_replace(true);
    }

    pub(crate) fn until_shutdown<S: Stream>(&self, stream: S) -> impl Stream<Item = S::Item> {
        // 종료 직전에 인증을 마친 요청도 이미 전달된 종료 신호를 관찰해야 한다.
        let mut closing = self.closing.subscribe();
        stream.take_until(async move {
            let _ = closing.wait_for(|closed| *closed).await;
        })
    }

    pub fn latest_seq(&self) -> i64 {
        self.latest_seq.load(Ordering::Acquire)
    }

    pub fn notify(&self, seq: i64) {
        self.latest_seq.fetch_max(seq, Ordering::Release);
        let _ = self.tx.send(seq);
    }
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

pub fn publish_event(db: &Database, bus: &EventBus, project_id: &str, kind: &str, payload: Value) -> i64 {
    let seq = db.append_event(project_id, kind, &payload).unwrap_or(0);
    bus.notify(seq);
    seq
}

pub fn publish_user_event(db: &Database, bus: &EventBus, user_id: &str, kind: &str, payload: Value) -> i64 {
    let seq = db
        .append_event(&format!("user:{user_id}"), kind, &payload)
        .unwrap_or(0);
    bus.notify(seq);
    seq
}
