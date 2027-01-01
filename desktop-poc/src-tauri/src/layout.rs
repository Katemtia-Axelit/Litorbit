use crate::native::{clamp_to_work_area, window_policy, RectI32, COMPONENT_LABELS};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub const LAYOUT_SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_FOLDER_ID: &str = "folder";
pub const FIXED_DOCK_WIDGET_ID: &str = "dock-system";
pub const ISOLATED_LAYOUT_FILENAME: &str = "litorbit-desktop-poc-layout.v1.json";

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub type WidgetId = String;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "camelCase")]
pub enum ContainerRef {
    Desktop,
    Folder(String),
    Dock,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPlacement {
    pub id: WidgetId,
    pub title: String,
    pub container: ContainerRef,
    pub pinned: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub min_width: i32,
    pub min_height: i32,
    pub max_width: i32,
    pub max_height: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutDocument {
    pub schema_version: u32,
    pub revision: u64,
    pub dock_locked: bool,
    pub work_area: RectI32,
    pub widgets: Vec<WidgetPlacement>,
    pub windows: HashMap<String, RectI32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragTransaction {
    pub widget_id: WidgetId,
    pub snapshot: LayoutDocument,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSnapshotView {
    pub committed: LayoutDocument,
    pub working: LayoutDocument,
    pub dirty: bool,
    pub active_drag_widget: Option<WidgetId>,
    pub last_error: Option<String>,
    pub isolated_storage_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LayoutError {
    InvalidWidgetId(String),
    DuplicateWidgetId(String),
    UnknownWidget(String),
    UnknownContainer(String),
    DockIsFixed(String),
    DockInvariantViolated(String),
    DragAlreadyActive(String),
    SizeOutOfBounds(String),
    InvalidSchemaVersion(u32),
    InvalidPath(String),
    Io(String),
    Serialization(String),
}

impl fmt::Display for LayoutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidWidgetId(m) => write!(f, "INVALID_WIDGET_ID: {}", m),
            Self::DuplicateWidgetId(m) => write!(f, "DUPLICATE_WIDGET_ID: {}", m),
            Self::UnknownWidget(m) => write!(f, "UNKNOWN_WIDGET: {}", m),
            Self::UnknownContainer(m) => write!(f, "UNKNOWN_CONTAINER: {}", m),
            Self::DockIsFixed(m) => write!(f, "DOCK_IS_FIXED: {}", m),
            Self::DockInvariantViolated(m) => write!(f, "DOCK_INVARIANT_VIOLATED: {}", m),
            Self::DragAlreadyActive(m) => write!(f, "DRAG_ALREADY_ACTIVE: {}", m),
            Self::SizeOutOfBounds(m) => write!(f, "SIZE_OUT_OF_BOUNDS: {}", m),
            Self::InvalidSchemaVersion(v) => write!(f, "INVALID_SCHEMA_VERSION: {}", v),
            Self::InvalidPath(m) => write!(f, "INVALID_LAYOUT_PATH: {}", m),
            Self::Io(m) => write!(f, "LAYOUT_IO_ERROR: {}", m),
            Self::Serialization(m) => write!(f, "LAYOUT_SERIALIZATION_ERROR: {}", m),
        }
    }
}

impl std::error::Error for LayoutError {}

fn is_valid_widget_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 48
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

pub fn default_layout_document(work_area: RectI32) -> LayoutDocument {
    let safe_work = RectI32 {
        x: work_area.x,
        y: work_area.y,
        width: work_area.width.max(480),
        height: work_area.height.max(360),
    };

    let mut windows = HashMap::new();
    let margin = 24;
    let gap = 16;
    let clock = window_policy("clock").expect("clock policy");
    let mal = window_policy("mal").expect("mal policy");
    let folder = window_policy("folder").expect("folder policy");
    let dock = window_policy("dock").expect("dock policy");

    windows.insert(
        "clock".to_string(),
        clamp_to_work_area(
            RectI32 {
                x: safe_work.x + margin,
                y: safe_work.y + margin,
                width: clock.default_w,
                height: clock.default_h,
            },
            safe_work,
            clock.min_w,
            clock.min_h,
            clock.max_w,
            clock.max_h,
        ),
    );
    windows.insert(
        "mal".to_string(),
        clamp_to_work_area(
            RectI32 {
                x: safe_work.x + margin,
                y: safe_work.y + margin + clock.default_h + gap,
                width: mal.default_w,
                height: mal.default_h,
            },
            safe_work,
            mal.min_w,
            mal.min_h,
            mal.max_w,
            mal.max_h,
        ),
    );
    windows.insert(
        "folder".to_string(),
        clamp_to_work_area(
            RectI32 {
                x: safe_work.x + margin + clock.default_w + gap,
                y: safe_work.y + margin,
                width: folder.default_w,
                height: folder.default_h,
            },
            safe_work,
            folder.min_w,
            folder.min_h,
            folder.max_w,
            folder.max_h,
        ),
    );
    windows.insert(
        "dock".to_string(),
        clamp_to_work_area(
            RectI32 {
                x: safe_work.x + ((safe_work.width - dock.default_w) / 2),
                y: safe_work.y + safe_work.height - dock.default_h - 14,
                width: dock.default_w,
                height: dock.default_h,
            },
            safe_work,
            dock.min_w,
            dock.min_h,
            dock.max_w,
            dock.max_h,
        ),
    );

    let widgets = vec![
        WidgetPlacement {
            id: FIXED_DOCK_WIDGET_ID.to_string(),
            title: "System Dock".to_string(),
            container: ContainerRef::Dock,
            pinned: true,
            x: safe_work.x + ((safe_work.width - 360) / 2),
            y: safe_work.y + safe_work.height - 86,
            width: 360,
            height: 64,
            min_width: 360,
            min_height: 64,
            max_width: 720,
            max_height: 104,
        },
        WidgetPlacement {
            id: "item-notes".to_string(),
            title: "Notes (Stub)".to_string(),
            container: ContainerRef::Folder(DEFAULT_FOLDER_ID.to_string()),
            pinned: false,
            x: safe_work.x + 24,
            y: safe_work.y + 24,
            width: 140,
            height: 84,
            min_width: 100,
            min_height: 64,
            max_width: 280,
            max_height: 200,
        },
        WidgetPlacement {
            id: "item-archive".to_string(),
            title: "Archive (Stub)".to_string(),
            container: ContainerRef::Folder(DEFAULT_FOLDER_ID.to_string()),
            pinned: false,
            x: safe_work.x + 180,
            y: safe_work.y + 24,
            width: 140,
            height: 84,
            min_width: 100,
            min_height: 64,
            max_width: 280,
            max_height: 200,
        },
        WidgetPlacement {
            id: "item-timer".to_string(),
            title: "Timer (Stub)".to_string(),
            container: ContainerRef::Desktop,
            pinned: false,
            x: safe_work.x + 360,
            y: safe_work.y + 300,
            width: 150,
            height: 92,
            min_width: 110,
            min_height: 64,
            max_width: 300,
            max_height: 220,
        },
        WidgetPlacement {
            id: "item-bounds".to_string(),
            title: "Bounds Check".to_string(),
            container: ContainerRef::Folder(DEFAULT_FOLDER_ID.to_string()),
            pinned: false,
            x: safe_work.x + 24,
            y: safe_work.y + 120,
            width: 140,
            height: 84,
            min_width: 100,
            min_height: 64,
            max_width: 280,
            max_height: 200,
        },
    ];

    LayoutDocument {
        schema_version: LAYOUT_SCHEMA_VERSION,
        revision: 1,
        dock_locked: true,
        work_area: safe_work,
        widgets,
        windows,
    }
}

pub fn validate_document(doc: &LayoutDocument) -> Result<(), LayoutError> {
    if doc.schema_version != LAYOUT_SCHEMA_VERSION {
        return Err(LayoutError::InvalidSchemaVersion(doc.schema_version));
    }
    if doc.work_area.width <= 0 || doc.work_area.height <= 0 {
        return Err(LayoutError::SizeOutOfBounds(
            "work_area must have positive dimensions".to_string(),
        ));
    }
    if !doc.dock_locked {
        return Err(LayoutError::DockInvariantViolated(
            "dock_locked must remain true".to_string(),
        ));
    }

    let mut seen_ids = HashSet::new();
    let mut found_fixed_dock = false;

    for w in &doc.widgets {
        if !is_valid_widget_id(&w.id) {
            return Err(LayoutError::InvalidWidgetId(w.id.clone()));
        }
        if !seen_ids.insert(w.id.clone()) {
            return Err(LayoutError::DuplicateWidgetId(w.id.clone()));
        }

        if w.min_width <= 0
            || w.min_height <= 0
            || w.min_width > w.max_width
            || w.min_height > w.max_height
        {
            return Err(LayoutError::SizeOutOfBounds(format!(
                "invalid min/max bounds for {}",
                w.id
            )));
        }
        if w.width < w.min_width
            || w.width > w.max_width
            || w.height < w.min_height
            || w.height > w.max_height
        {
            return Err(LayoutError::SizeOutOfBounds(format!(
                "size {}x{} out of bounds for {}",
                w.width, w.height, w.id
            )));
        }

        match &w.container {
            ContainerRef::Desktop => {
                if w.id == FIXED_DOCK_WIDGET_ID {
                    return Err(LayoutError::DockInvariantViolated(
                        "fixed dock cannot reside on Desktop".to_string(),
                    ));
                }
            }
            ContainerRef::Folder(folder_id) => {
                if folder_id != DEFAULT_FOLDER_ID {
                    return Err(LayoutError::UnknownContainer(folder_id.clone()));
                }
                if w.id == FIXED_DOCK_WIDGET_ID {
                    return Err(LayoutError::DockInvariantViolated(
                        "fixed dock cannot reside in Folder".to_string(),
                    ));
                }
            }
            ContainerRef::Dock => {
                if !w.pinned {
                    return Err(LayoutError::DockInvariantViolated(format!(
                        "dock widget {} must remain pinned",
                        w.id
                    )));
                }
                if w.id == FIXED_DOCK_WIDGET_ID {
                    found_fixed_dock = true;
                } else {
                    return Err(LayoutError::DockIsFixed(format!(
                        "unexpected widget {} in fixed dock",
                        w.id
                    )));
                }
            }
        }
    }

    if !found_fixed_dock {
        return Err(LayoutError::DockInvariantViolated(
            "fixed dock widget missing".to_string(),
        ));
    }

    for (label, rect) in &doc.windows {
        if !COMPONENT_LABELS.contains(&label.as_str()) {
            return Err(LayoutError::UnknownContainer(label.clone()));
        }
        let policy = window_policy(label).expect("known component policy");
        if rect.width < policy.min_w
            || rect.width > policy.max_w
            || rect.height < policy.min_h
            || rect.height > policy.max_h
        {
            return Err(LayoutError::SizeOutOfBounds(format!(
                "window {} size {}x{} out of bounds",
                label, rect.width, rect.height
            )));
        }
    }

    Ok(())
}

pub fn load_layout(path: &Path) -> Result<LayoutDocument, LayoutError> {
    let raw = fs::read_to_string(path).map_err(|e| LayoutError::Io(e.to_string()))?;
    let doc: LayoutDocument =
        serde_json::from_str(&raw).map_err(|e| LayoutError::Serialization(e.to_string()))?;
    validate_document(&doc)?;
    Ok(doc)
}

pub fn save_layout_atomic(path: &Path, doc: &LayoutDocument) -> Result<(), LayoutError> {
    validate_document(doc)?;

    if path.as_os_str().is_empty() {
        return Err(LayoutError::InvalidPath("empty layout path".to_string()));
    }
    if path.is_dir() {
        return Err(LayoutError::InvalidPath(
            "layout path points to a directory".to_string(),
        ));
    }
    let Some(parent) = path.parent() else {
        return Err(LayoutError::InvalidPath(
            "layout path has no parent directory".to_string(),
        ));
    };
    if parent.as_os_str().is_empty() {
        return Err(LayoutError::InvalidPath(
            "layout parent directory is empty".to_string(),
        ));
    }
    if parent.exists() && !parent.is_dir() {
        return Err(LayoutError::InvalidPath(
            "layout parent is not a directory".to_string(),
        ));
    }
    fs::create_dir_all(parent).map_err(|e| LayoutError::Io(e.to_string()))?;

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| LayoutError::InvalidPath("non-utf8 layout filename".to_string()))?;
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{}.tmp.{}.{}", file_name, std::process::id(), seq));

    let payload =
        serde_json::to_string_pretty(doc).map_err(|e| LayoutError::Serialization(e.to_string()))?;

    let write_res = (|| -> Result<(), LayoutError> {
        let mut file = fs::File::create(&tmp_path).map_err(|e| LayoutError::Io(e.to_string()))?;
        file.write_all(payload.as_bytes())
            .map_err(|e| LayoutError::Io(e.to_string()))?;
        file.sync_all().map_err(|e| LayoutError::Io(e.to_string()))?;
        drop(file);

        // Verify round-trip parse and invariants before replacing target.
        let _verified = load_layout(&tmp_path)?;
        fs::rename(&tmp_path, path).map_err(|e| LayoutError::Io(e.to_string()))?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }

    write_res
}

pub struct LayoutState {
    committed: LayoutDocument,
    working: LayoutDocument,
    active_drag: Option<DragTransaction>,
    last_error: Option<String>,
    storage_label: Option<String>,
}

impl LayoutState {
    pub fn new(doc: LayoutDocument, storage_label: Option<String>) -> Result<Self, LayoutError> {
        validate_document(&doc)?;
        Ok(Self {
            committed: doc.clone(),
            working: doc,
            active_drag: None,
            last_error: None,
            storage_label,
        })
    }

    pub fn load_or_init(path: Option<&Path>, work_area: RectI32) -> Self {
        let storage_label = path
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .map(|s| s.to_string());

        if let Some(p) = path {
            if p.exists() {
                match load_layout(p) {
                    Ok(mut doc) => {
                        doc.work_area = RectI32 {
                            x: work_area.x,
                            y: work_area.y,
                            width: work_area.width.max(480),
                            height: work_area.height.max(360),
                        };
                        return Self {
                            committed: doc.clone(),
                            working: doc,
                            active_drag: None,
                            last_error: None,
                            storage_label,
                        };
                    }
                    Err(err) => {
                        let fallback = default_layout_document(work_area);
                        return Self {
                            committed: fallback.clone(),
                            working: fallback,
                            active_drag: None,
                            last_error: Some(format!("FALLBACK_TO_DEFAULT: {}", err)),
                            storage_label,
                        };
                    }
                }
            }
        }

        let default_doc = default_layout_document(work_area);
        Self {
            committed: default_doc.clone(),
            working: default_doc,
            active_drag: None,
            last_error: None,
            storage_label,
        }
    }

    pub fn snapshot_view(&self) -> LayoutSnapshotView {
        LayoutSnapshotView {
            committed: self.committed.clone(),
            working: self.working.clone(),
            dirty: self.working != self.committed,
            active_drag_widget: self.active_drag.as_ref().map(|d| d.widget_id.clone()),
            last_error: self.last_error.clone(),
            isolated_storage_label: self.storage_label.clone(),
        }
    }

    pub fn working(&self) -> &LayoutDocument {
        &self.working
    }

    pub fn committed(&self) -> &LayoutDocument {
        &self.committed
    }

    pub fn begin_drag(&mut self, widget_id: &str) -> Result<(), LayoutError> {
        if let Some(active) = &self.active_drag {
            return Err(LayoutError::DragAlreadyActive(active.widget_id.clone()));
        }
        let widget = self
            .working
            .widgets
            .iter()
            .find(|w| w.id == widget_id)
            .ok_or_else(|| LayoutError::UnknownWidget(widget_id.to_string()))?;

        if widget.pinned || widget.container == ContainerRef::Dock {
            return Err(LayoutError::DockIsFixed(widget.id.clone()));
        }

        self.active_drag = Some(DragTransaction {
            widget_id: widget.id.clone(),
            snapshot: self.working.clone(),
        });
        Ok(())
    }

    pub fn move_widget(
        &mut self,
        widget_id: &str,
        target: ContainerRef,
        x: i32,
        y: i32,
    ) -> Result<WidgetPlacement, LayoutError> {
        if target == ContainerRef::Dock {
            return Err(LayoutError::DockIsFixed(
                "cannot drop widgets into fixed dock".to_string(),
            ));
        }
        if let ContainerRef::Folder(ref fid) = target {
            if fid != DEFAULT_FOLDER_ID {
                return Err(LayoutError::UnknownContainer(fid.clone()));
            }
        }

        let work = self.working.work_area;
        let idx = self
            .working
            .widgets
            .iter()
            .position(|w| w.id == widget_id)
            .ok_or_else(|| LayoutError::UnknownWidget(widget_id.to_string()))?;

        if self.working.widgets[idx].pinned
            || self.working.widgets[idx].container == ContainerRef::Dock
        {
            return Err(LayoutError::DockIsFixed(widget_id.to_string()));
        }

        let updated = {
            let w = &mut self.working.widgets[idx];
            let clamped = clamp_to_work_area(
                RectI32 {
                    x,
                    y,
                    width: w.width,
                    height: w.height,
                },
                work,
                w.min_width,
                w.min_height,
                w.max_width,
                w.max_height,
            );
            w.container = target;
            w.x = clamped.x;
            w.y = clamped.y;
            w.width = clamped.width;
            w.height = clamped.height;
            w.clone()
        };

        self.working.revision += 1;
        validate_document(&self.working)?;
        Ok(updated)
    }

    pub fn resize_widget(
        &mut self,
        widget_id: &str,
        width: i32,
        height: i32,
    ) -> Result<WidgetPlacement, LayoutError> {
        let work = self.working.work_area;
        let idx = self
            .working
            .widgets
            .iter()
            .position(|w| w.id == widget_id)
            .ok_or_else(|| LayoutError::UnknownWidget(widget_id.to_string()))?;

        if self.working.widgets[idx].pinned
            || self.working.widgets[idx].container == ContainerRef::Dock
        {
            return Err(LayoutError::DockIsFixed(widget_id.to_string()));
        }

        let updated = {
            let w = &mut self.working.widgets[idx];
            let clamped = clamp_to_work_area(
                RectI32 {
                    x: w.x,
                    y: w.y,
                    width,
                    height,
                },
                work,
                w.min_width,
                w.min_height,
                w.max_width,
                w.max_height,
            );
            w.x = clamped.x;
            w.y = clamped.y;
            w.width = clamped.width;
            w.height = clamped.height;
            w.clone()
        };

        self.working.revision += 1;
        validate_document(&self.working)?;
        Ok(updated)
    }

    pub fn set_window_rect(&mut self, label: &str, rect: RectI32) -> Result<(), LayoutError> {
        let policy = window_policy(label)
            .ok_or_else(|| LayoutError::UnknownContainer(label.to_string()))?;
        let clamped = clamp_to_work_area(
            rect,
            self.working.work_area,
            policy.min_w,
            policy.min_h,
            policy.max_w,
            policy.max_h,
        );
        self.working.windows.insert(label.to_string(), clamped);
        self.working.revision += 1;
        Ok(())
    }

    /// Cancels an active drag (or uncommitted working changes) and rolls back strictly.
    pub fn cancel_drag(&mut self) -> LayoutDocument {
        if let Some(tx) = self.active_drag.take() {
            self.working = tx.snapshot;
        } else {
            self.working = self.committed.clone();
        }
        self.working.clone()
    }

    /// Atomically persists working layout; on ANY failure, strictly rolls back working state.
    pub fn commit_with_save(&mut self, path: &Path) -> Result<LayoutDocument, LayoutError> {
        if let Err(err) = save_layout_atomic(path, &self.working) {
            self.working = self.committed.clone();
            self.active_drag = None;
            self.last_error = Some(err.to_string());
            return Err(err);
        }
        self.committed = self.working.clone();
        self.active_drag = None;
        self.last_error = None;
        Ok(self.committed.clone())
    }
}

pub fn isolated_layout_path_from_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(ISOLATED_LAYOUT_FILENAME)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard {
        path: PathBuf,
    }

    impl TempDirGuard {
        fn new(tag: &str) -> Self {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "litorbit-poc-layout-test-{}-{}-{}",
                tag,
                std::process::id(),
                seq
            ));
            fs::create_dir_all(&dir).expect("create temp test dir");
            Self { path: dir }
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn test_work_area() -> RectI32 {
        RectI32 {
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
        }
    }

    #[test]
    fn enforces_unique_ownership_when_moving_in_and_out_of_folder() {
        let doc = default_layout_document(test_work_area());
        let initial_count = doc.widgets.len();
        let mut state = LayoutState::new(doc, None).expect("valid default");

        // Move item-notes from Folder("folder") -> Desktop
        state.begin_drag("item-notes").expect("begin drag");
        let moved_out = state
            .move_widget("item-notes", ContainerRef::Desktop, 420, 260)
            .expect("move out to desktop");
        assert_eq!(moved_out.container, ContainerRef::Desktop);
        assert_eq!(state.working().widgets.len(), initial_count);
        assert_eq!(
            state
                .working()
                .widgets
                .iter()
                .filter(|w| w.id == "item-notes")
                .count(),
            1
        );

        // Move item-timer from Desktop -> Folder("folder")
        let moved_in = state
            .move_widget(
                "item-timer",
                ContainerRef::Folder(DEFAULT_FOLDER_ID.to_string()),
                30,
                30,
            )
            .expect("move into folder");
        assert_eq!(
            moved_in.container,
            ContainerRef::Folder(DEFAULT_FOLDER_ID.to_string())
        );
        assert_eq!(state.working().widgets.len(), initial_count);
    }

    #[test]
    fn rejects_duplicate_widget_ids_on_validation_and_load() {
        let dir = TempDirGuard::new("dup");
        let path = dir.path.join("layout.json");

        let mut doc = default_layout_document(test_work_area());
        let dup = doc.widgets[1].clone();
        doc.widgets.push(dup);

        assert!(matches!(
            validate_document(&doc),
            Err(LayoutError::DuplicateWidgetId(_))
        ));

        let raw = serde_json::to_string_pretty(&doc).expect("serialize");
        fs::write(&path, raw).expect("write corrupt dup layout");
        assert!(matches!(
            load_layout(&path),
            Err(LayoutError::DuplicateWidgetId(_))
        ));
    }

    #[test]
    fn fixed_dock_cannot_be_dragged_resized_or_dropped_into() {
        let mut state =
            LayoutState::new(default_layout_document(test_work_area()), None).expect("init");

        assert!(matches!(
            state.begin_drag(FIXED_DOCK_WIDGET_ID),
            Err(LayoutError::DockIsFixed(_))
        ));
        assert!(matches!(
            state.move_widget(FIXED_DOCK_WIDGET_ID, ContainerRef::Desktop, 10, 10),
            Err(LayoutError::DockIsFixed(_))
        ));
        assert!(matches!(
            state.resize_widget(FIXED_DOCK_WIDGET_ID, 500, 90),
            Err(LayoutError::DockIsFixed(_))
        ));
        assert!(matches!(
            state.move_widget("item-timer", ContainerRef::Dock, 10, 10),
            Err(LayoutError::DockIsFixed(_))
        ));
    }

    #[test]
    fn resize_and_move_respect_bounds_and_work_area() {
        let mut state =
            LayoutState::new(default_layout_document(test_work_area()), None).expect("init");

        let resized = state
            .resize_widget("item-timer", 9999, 5)
            .expect("resize clamped");
        assert_eq!(resized.width, 300);
        assert_eq!(resized.height, 64);

        let moved = state
            .move_widget("item-timer", ContainerRef::Desktop, 5000, -100)
            .expect("move clamped");
        assert_eq!(moved.x, 1280 - resized.width);
        assert_eq!(moved.y, 0);
    }

    #[test]
    fn cancel_drag_rolls_back_to_pre_drag_state() {
        let mut state =
            LayoutState::new(default_layout_document(test_work_area()), None).expect("init");
        let before = state.working().clone();

        state.begin_drag("item-notes").expect("begin drag");
        state
            .move_widget("item-notes", ContainerRef::Desktop, 500, 400)
            .expect("move");
        assert_ne!(state.working(), &before);

        let rolled_back = state.cancel_drag();
        assert_eq!(&rolled_back, &before);
        assert_eq!(state.working(), &before);
    }

    #[test]
    fn save_failure_strictly_rolls_back_memory_and_preserves_disk_file() {
        let dir = TempDirGuard::new("rollback");
        let good_path = dir.path.join("layout.json");
        let mut state =
            LayoutState::new(default_layout_document(test_work_area()), None).expect("init");

        // Initial commit succeeds.
        state
            .move_widget("item-notes", ContainerRef::Desktop, 320, 240)
            .expect("move");
        let committed_before = state.commit_with_save(&good_path).expect("initial save");
        let disk_before = fs::read_to_string(&good_path).expect("read committed file");

        // Attempt a subsequent edit and save to a guaranteed-failing path (existing directory).
        let bad_path = dir.path.join("occupied_dir");
        fs::create_dir_all(&bad_path).expect("create dir to force save error");

        state
            .move_widget(
                "item-notes",
                ContainerRef::Folder(DEFAULT_FOLDER_ID.to_string()),
                20,
                20,
            )
            .expect("edit before failing save");
        let err = state.commit_with_save(&bad_path);
        assert!(err.is_err());

        // Working state rolled back strictly to committed state; error recorded; disk file untouched.
        assert_eq!(state.working(), &committed_before);
        assert_eq!(state.committed(), &committed_before);
        assert!(state.snapshot_view().last_error.is_some());
        assert_eq!(fs::read_to_string(&good_path).expect("re-read"), disk_before);
    }

    #[test]
    fn restart_recovery_restores_persisted_containers_and_window_bounds() {
        let dir = TempDirGuard::new("restart");
        let layout_path = isolated_layout_path_from_dir(&dir.path);

        let mut state = LayoutState::load_or_init(Some(&layout_path), test_work_area());
        state
            .move_widget("item-archive", ContainerRef::Desktop, 600, 310)
            .expect("move to desktop");
        state
            .set_window_rect(
                "folder",
                RectI32 {
                    x: 400,
                    y: 120,
                    width: 440,
                    height: 340,
                },
            )
            .expect("update folder bounds");
        let saved = state
            .commit_with_save(&layout_path)
            .expect("atomic save succeeds");

        // Simulate restart with a fresh LayoutState.
        let reloaded = LayoutState::load_or_init(Some(&layout_path), test_work_area());
        assert_eq!(reloaded.committed(), &saved);
        let item = reloaded
            .committed()
            .widgets
            .iter()
            .find(|w| w.id == "item-archive")
            .expect("item exists");
        assert_eq!(item.container, ContainerRef::Desktop);
        assert_eq!(item.x, 600);
        assert_eq!(item.y, 310);
        assert_eq!(
            reloaded.committed().windows.get("folder"),
            Some(&RectI32 {
                x: 400,
                y: 120,
                width: 440,
                height: 340
            })
        );
    }
}
