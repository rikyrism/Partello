//! Shared "up next" list. The playing item lives in [`super::playback::Playback`].

use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct QueueItem {
    pub id: Uuid,
    pub video_id: String,
    pub title: String,
    pub author: Option<String>,
    pub thumbnail_url: String,
    pub start: Option<u32>,
    pub added_by: Uuid,
    pub added_by_name: String,
    /// Address of an uploaded file; `None` for YouTube videos (`video_id`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_url: Option<String>,
    /// WebVTT subtitles of an uploaded file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle_url: Option<String>,
    /// Every subtitle file of an uploaded file (one per language).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subtitle_tracks: Vec<crate::uploads::SubtitleTrack>,
}

#[derive(Debug, Default)]
pub struct Queue {
    items: VecDeque<QueueItem>,
}

impl Queue {
    pub fn from_items(items: Vec<QueueItem>) -> Self {
        Self { items: items.into() }
    }

    pub fn items(&self) -> Vec<QueueItem> {
        self.items.iter().cloned().collect()
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn get(&self, id: Uuid) -> Option<&QueueItem> {
        self.items.iter().find(|i| i.id == id)
    }

    /// Returns false when the queue is at capacity.
    pub fn push(&mut self, item: QueueItem, max_len: usize) -> bool {
        if self.items.len() >= max_len {
            return false;
        }
        self.items.push_back(item);
        true
    }

    /// Adds in turns: everyone's first song comes before anyone's second.
    /// `playing` is whose song is on now; it counts as their first.
    pub fn push_in_turn(&mut self, item: QueueItem, playing: Option<Uuid>, max_len: usize) -> bool {
        if self.items.len() >= max_len {
            return false;
        }
        let mut turns: HashMap<Uuid, usize> = playing.map(|p| (p, 1)).into_iter().collect();
        let rounds: Vec<usize> = self
            .items
            .iter()
            .map(|i| {
                let n = turns.entry(i.added_by).or_default();
                *n += 1;
                *n
            })
            .collect();
        let round = turns.get(&item.added_by).copied().unwrap_or_default() + 1;
        let at = rounds.iter().position(|r| *r > round).unwrap_or(self.items.len());
        self.items.insert(at, item);
        true
    }

    /// Puts an item in front of `before`, or at `index` when that one is gone.
    /// Returns false when the queue is at capacity.
    pub fn put_back(&mut self, item: QueueItem, before: Option<Uuid>, index: usize, max_len: usize) -> bool {
        if self.items.len() >= max_len {
            return false;
        }
        let at = before.and_then(|id| self.items.iter().position(|i| i.id == id)).unwrap_or(index);
        self.items.insert(at.min(self.items.len()), item);
        true
    }

    pub fn remove(&mut self, id: Uuid) -> Option<QueueItem> {
        let idx = self.items.iter().position(|i| i.id == id)?;
        self.items.remove(idx)
    }

    /// Removes every entry of an uploaded file. True when there was one.
    pub fn remove_upload(&mut self, upload_id: &str) -> bool {
        let before = self.items.len();
        self.items.retain(|i| i.media_url.is_none() || i.video_id != upload_id);
        self.items.len() != before
    }

    pub fn pop_next(&mut self) -> Option<QueueItem> {
        self.items.pop_front()
    }

    /// Moves an item to `to_index` (clamped). Returns false when the id is unknown.
    pub fn move_to(&mut self, id: Uuid, to_index: usize) -> bool {
        let Some(item) = self.remove(id) else {
            return false;
        };
        let idx = to_index.min(self.items.len());
        self.items.insert(idx, item);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(n: u8) -> QueueItem {
        QueueItem {
            id: Uuid::from_bytes([n; 16]),
            video_id: format!("video{n:06}"),
            title: format!("Video {n}"),
            author: None,
            thumbnail_url: String::new(),
            start: None,
            added_by: Uuid::nil(),
            added_by_name: "a".into(),
            media_url: None,
            subtitle_url: None,
            subtitle_tracks: Vec::new(),
        }
    }

    #[test]
    fn push_respects_capacity() {
        let mut q = Queue::default();
        assert!(q.push(item(1), 2));
        assert!(q.push(item(2), 2));
        assert!(!q.push(item(3), 2));
        assert_eq!(q.len(), 2);
    }

    #[test]
    fn people_take_turns() {
        let by = |n: u8, who: u128| QueueItem {
            added_by: Uuid::from_u128(who),
            ..item(n)
        };
        let mut q = Queue::default();
        let on = Some(Uuid::from_u128(1));
        for i in [by(1, 1), by(2, 1), by(3, 2), by(4, 2), by(5, 3)] {
            assert!(q.push_in_turn(i, on, 5));
        }
        // 1 is playing already, so 2 and 3 go first.
        let order: Vec<_> = q.items().iter().map(|i| i.title.clone()).collect();
        assert_eq!(order, ["Video 3", "Video 5", "Video 1", "Video 4", "Video 2"]);
        assert!(!q.push_in_turn(by(6, 4), on, 5), "full");
    }

    #[test]
    fn remove_pop_and_move() {
        let mut q = Queue::default();
        for n in 1..=4 {
            q.push(item(n), 10);
        }
        assert_eq!(q.remove(item(2).id).unwrap().title, "Video 2");
        assert!(q.remove(item(2).id).is_none());
        assert!(q.move_to(item(4).id, 0));
        assert_eq!(
            q.items().iter().map(|i| i.title.as_str()).collect::<Vec<_>>(),
            ["Video 4", "Video 1", "Video 3"]
        );
        assert!(q.move_to(item(4).id, 99), "index is clamped");
        assert_eq!(q.items().last().unwrap().title, "Video 4");
        assert_eq!(q.pop_next().unwrap().title, "Video 1");
        assert!(!q.move_to(Uuid::new_v4(), 0));
    }
}
