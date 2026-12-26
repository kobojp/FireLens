export type SharedIssueChange = {
  path: string
  category: string
  category_name: string
  code: string
  building: string | null
  kind: 'added' | 'updated' | 'cleared'
  before: string | null
  after: string | null
  source_device: string | null
  event_at: string | null
}

export type SharedIssueCandidate = {
  label_name: string
  event_id: string
  device: string
  value: Record<string, unknown>
  at: string
}
export type SharedIssueConflict = {
  key: string
  kind: 'issue' | 'label'
  candidates: SharedIssueCandidate[]
}
export type SharedIssueStatus = {
  local_total: number
  last_result?: SharedSyncResult | null
  sync_error?: string | null
  enabled: boolean
  root_id: number
  pending: number
  last_read: string | null
  state: string
  shared_folder: string
  warning: string
  manual_review: boolean
  applied?: number
  synced_at?: string
  changes?: { added: number, updated: number, cleared: number }
  change_details?: SharedIssueChange[]
  conflicts?: SharedIssueConflict[]
  verified_events?: number
}
export type SharedSyncResult = {
  root_id: number
  at: string
  local_total: number
  summary: { added: number; updated: number; cleared: number; conflicts: number }
  conflicts: SharedIssueConflict[]
  changes: {
    kind: 'added' | 'updated' | 'cleared'
    path: string
    code: string
    category: string
    category_name: string
    building: string | null
    before: string | null
    after: string | null
    device: string | null
    at: string | null
  }[]
}
export type SharedIssueBackup = {
  id: string
  time: string
  reason: string
  labels: number
  items: number
  current_items?: number
  adding?: number
  removing?: number
  changing?: number
  changes?: { path: string; before: string | null; after: string | null; kind: string }[]
}
export type QualityPhoto = PhotoRecord & {
  status: 'high' | 'possible' | 'normal' | 'uncertain' | 'unscanned'
  score: number | null
  reason: string | null
  issues: string[]
  review: string
  stale: boolean
  display_slot?: string | null
  filename_issue?: boolean
  suggested_filename?: string | null
  filename_reason?: string | null
  multi_slot?: boolean
}
export type QualityItem = {
  id: number
  code: string
  category: string
  year: string
  period: string
  building: string
  slots: string[]
  photos: QualityPhoto[]
  missing_slots: string[]
  problems: number
  duplicate_slots?: string[]
  special?: boolean
  name_variants?: { type: string; value: string; suggestion: string; reason: string }[]
}
export type QualityGallery = {
  total: number
  total_devices: number
  flagged_photos: number
  items: QualityItem[]
}
export type DuplicatePhotoRecord = {
  photo_id: number
  item_id: number
  filename: string
  relative_path: string
  category: string
  category_code: string
  code: string
  year: string
  period: string
  building: string
  slot: string | null
  mtime_ns: number
}
export type DuplicateGroup = {
  scope?: 'same' | 'cross' | 'mixed'
  allowed_pairs?: [string, string][]
  remaining_pairs?: number
  sha256: string
  count: number
  device_count: number
  photos: DuplicatePhotoRecord[]
}
export type DuplicateReadiness = {
  root_id: number
  total: number
  pending: number
  cloud_placeholder: number
  duplicate_scan_state: string
}

export type DuplicateGallery = {
  indexed?: number
  pending_groups?: number
  offset?: number
  last_scan_at?: number | null
  total: number
  total_photos: number
  total_devices: number
  pending: number
  skipped: number
  groups: DuplicateGroup[]
}
export type DuplicateJob = {
  analysis_started_at?: number | null
  state: string
  phase: string
  full: boolean
  total: number
  done: number
  analyzed: number
  cached: number
  skipped: number
  pending: number
  error: string
  started_at: number | null
  cancel?: boolean
}
export type DuplicateErrorInfo = {
  code: 'duplicate_photo' | 'duplicate_index_required'
  message: string
  matches?: DuplicatePhotoRecord[]
}

export type QualityJob = {
  state: string
  phase?: string
  started_at?: number | null
  analysis_started_at?: number | null
  total: number
  done: number
  analyzed: number
  cached: number
  skipped: number
  flagged: number
  cancel: boolean
  error: string
}
export type RootRecord = {
  id: number
  label: string
  path: string
  is_cloud_stream: number
  created_at: string
  last_scan_at: string | null
}

export type TreeNode = {
  issue_suggestion?: string
  type: 'category' | 'year' | 'period' | 'building' | 'item'
  key: string
  label: string
  children?: TreeNode[]
  id?: number
  status?: string
  photo_count?: number
}

export type PhotoRecord = {
  id: number
  filename: string
  relative_path: string
  extension: string
  slot: string | null
  size_bytes: number
  mtime_ns: number
  sha256?: string | null
  cloud_placeholder: number
}

export type SlotRule = { label: string; enabled: boolean; slots: string[] }

export type CategoryDefinition = {
  slot_rules?: SlotRule[]
  code: string
  name: string
  slots: string[]
  filename_aliases: Record<string, string>
}

export type ItemDetail = {
  revision?: string
  conditional_slots?: boolean
  id: number
  root_id: number
  category_id: number
  category_code: string
  category_name: string
  year: string
  period: string
  building: string
  code: string
  relative_path: string
  status: string
  photo_count: number
  slots: string[]
  custom_slots: string[]
  filename_aliases: Record<string, string>
  photos: PhotoRecord[]
  import_timing_ms?: { prepare_hash: number; duplicate_check: number; write_verify: number; index_audit: number; total: number }
}

export type ItemFolderRenameResult = {
  id: number
  root_id: number
  old_name: string
  new_name: string
  old_relative_path: string
  relative_path: string
  photo_count: number
}

export type IssueLabel = {
  id: number
  name: string
  sort_order: number
  active: number
  count?: number
}

export type ItemIssue = {
  root_id: number
  relative_path: string
  code: string
  label_id: number | null
  label_name: string | null
}

export type IssueStatisticRow = {
  root_id: number
  root_name: string
  item_relative_path: string
  category_code: string
  device_code: string
  label_id: number
  created_at: string
  updated_at: string
  item_id: number | null
  building: string | null
  year: string | null
  period: string | null
}

export type IssueStatistics = {
  labels: IssueLabel[]
  total: number
  items: IssueStatisticRow[]
}

export type PublicSheet = {
  id: string
  name: string
  url: string
  embed_url: string
}
export type OAuthClientSettings = { client_id: string, configured: boolean }
export type PrivateDriveStatus = {
  editable: boolean
  authenticated: boolean
  login_state: 'idle' | 'pending' | 'success' | 'error'
  error: string
  folder_id: string
  scopes: string[]
}
export type PrivateSheet = { id: string, name: string }
export type PrivateTab = { id: number, title: string }
export type PrivateCellUpdate = {
  saved: boolean
  row: number
  column: number
  value: string
}
export type PrivateCopyInfo = { row_count: number }
export type PrivateCopyChunk = {
  rows: string[][]
  start_row: number
  end_row: number
  start_column: number
  end_column: number
}
export type PrivateValues = {
  rows: string[][]
  start_row: number
  next_row: number | null
}

export type PublicSheetListing = {
  configured: boolean
  folder_id: string
  folder_url: string
  sheets: PublicSheet[]
  truncated?: boolean
  message?: string
}

export type ExportSaveResult = {
  saved: boolean
  filename: string
  path: string
  size: number
  open_token: string
  row_count?: number
}

export type ScanSummary = {
  root_id: number
  items: number
  photos: number
  categories: Record<string, number>
  added_items: number
  updated_items: number
  removed_items: number
  added_photos: number
  updated_photos: number
  removed_photos: number
}

export type ScanJobStatus = {
  root_id: number
  state: 'idle' | 'running' | 'completed' | 'cancelled' | 'error'
  started_at: string | null
  finished_at: string | null
  cancel_requested: boolean
  summary: ScanSummary | null
  error: string | null
}

export type ItemFolderCreate = {
  sync_issue?: boolean
  root_id: number
  category_code: string
  year: string
  period: string
  building: string
  code: string
}

export type StructureFolderResult = {
  root_id: number
  category_code: string
  year: string
  period: string
  building?: string
  relative_path: string
  created: boolean
}


export type LedgerRecord = {
  id: number
  name: string
  source_type: 'xlsx' | 'text'
  imported_at: string
  source_sha256: string | null
  source_filename: string | null
  row_count: number
}

export type LedgerRowRecord = {
  id: number
  row_no: number
  section: string
  device_no: string
  specification: string
  last_replacement_date: string
  raw_json: string
}

export type LedgerDetail = LedgerRecord & {
  source_text: string | null
  rows: LedgerRowRecord[]
}

export type LedgerDeleteResult = {
  deleted: boolean
  ledger_id: number
  name: string
  row_count: number
  reshoot_marks_deleted: number
}

export type LedgerImportPreviewRow = {
  source_row: number
  section: string
  device_no: string
  valid: boolean
  duplicate: boolean
  warnings: string[]
  error: string | null
}

export type LedgerImportPreview = {
  has_header: boolean
  total_rows: number
  valid_count: number
  duplicate_count: number
  invalid_count: number
  source_filename?: string | null
  rows: LedgerImportPreviewRow[]
}

export type AliasRecord = {
  id: number
  alias_type: string
  source_value: string
  target_value: string
  confirmed: number
}

export type ReconcileFound = {
  item_id: number
  year: string
  period: string
  building: string
  relative_path: string
  photo_count: number
  missing_slots: string[]
  naming_suggestions: { filename: string; suggestion: string }[]
  unmapped_count?: number
  status: string
}

export type ReconcileRow = {
  kind: 'ledger' | 'extra' | 'special' | 'slot_only'
  category: 'extinguisher' | 'box' | 'lamp'
  row_no: number | null
  section: string
  expected_building: string
  device_no: string
  specification: string
  last_replacement_date: string
  status: string
  classification: 'complete' | 'partial_missing' | 'no_photos' | 'no_folder' | 'unmapped_legacy'
  found: ReconcileFound[]
  missing_slots: string[]
  naming_suggestions: { filename: string; suggestion: string }[]
  near_candidates: string[]
  building_match?: boolean
  marked_reshot: boolean
  matched_by_note?: boolean
  matched_folder_name?: string | null
}

export type ReconcileResult = {
  root_id: number
  ledger_id: number
  ledger_name: string
  category_code?: 'extinguisher' | 'box' | 'lamp'
  period: string | null
  total: number
  complete: number
  completion_rate: number
  counts: Record<string, number>
  classification_counts: Record<string, number>
  building_progress: { building: string; total: number; complete: number; rate: number }[]
  rows: ReconcileRow[]
  reshoot_text: string
}


export type OrganizerRenameCandidate = {
  candidate_id: string
  photo_id: number
  item_id: number
  category: string
  category_name: string
  code: string
  building: string
  period: string
  source_relative: string
  target_relative: string
  source_name: string
  target_name: string
  sha256: string
  reason: string
  safe: boolean
  blocked_reason: string | null
}

export type OrganizerDuplicatePhoto = {
  sha256: string
  count: number
  photos: {
    photo_id: number
    item_id: number
    category: string
    category_name: string
    code: string
    building: string
    period: string
    filename: string
    relative_path: string
  }[]
}

export type OrganizerDuplicateCode = {
  category: string
  category_name: string
  code: string
  count: number
  items: { item_id: number; building: string; period: string; relative_path: string }[]
}

export type OrganizerVariantIssue = {
  type: string
  value: string
  suggestion: string
  reason: string
  item_id: number
  category: string
  code: string
  relative_path: string
}

export type OrganizerDirtyFile = Omit<OrganizerRenameCandidate, 'candidate_id' | 'target_relative' | 'target_name'> & {
  candidate_id: string | null
  target_relative: string | null
  target_name: string | null
}

export type OrganizerAnalysis = {
  root_id: number
  summary: {
    photos: number
    dirty_names: number
    safe_renames: number
    duplicate_photo_groups: number
    duplicate_codes: number
    near_code_pairs: number
    variant_issues: number
    hash_errors: number
  }
  dirty_files: OrganizerDirtyFile[]
  rename_candidates: OrganizerRenameCandidate[]
  duplicate_photos: OrganizerDuplicatePhoto[]
  duplicate_codes: OrganizerDuplicateCode[]
  near_codes: { category: string; first: string; second: string }[]
  variant_issues: OrganizerVariantIssue[]
  hash_errors: { relative_path: string; error: string }[]
}

export type RenamePreview = {
  root_id: number
  selected: OrganizerRenameCandidate[]
  missing_candidate_ids: string[]
  safe_count: number
  blocked_count: number
}

export type RenameExecutionResult = {
  executed: {
    candidate_id: string
    rename_log_id: number
    source_relative: string
    target_relative: string
    sha256: string
  }[]
  failed: { candidate_id: string; error: string }[]
}

export type RenameHistoryRecord = {
  id: number
  root_id: number
  created_at: string
  source_path: string
  target_path: string
  sha256: string | null
  reverted_at: string | null
}

export type SlotTransferHistoryRecord = {
  id: number
  root_id: number
  created_at: string
  source_before: string
  source_after: string
  target_before: string | null
  target_after: string | null
  reverted_at: string | null
}

export type PhotoSlotTransferPreview = {
  mode: 'move' | 'swap'
  item_id: number
  root_id: number
  source_photo_id: number
  target_photo_id: number | null
  source_slot: string
  target_slot: string
  source_name: string
  target_name: string
  target_source_name: string | null
  target_new_name: string | null
  source_sha256: string
  target_sha256: string | null
}

export type PhotoRenamePreview = {
  photo_id: number
  item_id: number
  root_id: number
  source_name: string
  target_name: string
  source_relative: string
  target_relative: string
  sha256: string | null
  safe: boolean
  blocked_reason: string | null
}

export type PhotoRenameResult = {
  photo_id: number
  item_id: number
  root_id: number
  rename_log_id: number
  source_relative: string
  target_relative: string
  source_name: string
  target_name: string
  sha256: string
  item: ItemDetail
}


export type RootStatus = {
  root_id: number
  connected: boolean
  is_cloud_stream: boolean
  last_scan_at: string | null
  cached_items: number
  cached_photos: number
  cached_thumbnails: number
  cloud_placeholders: number
  pending_imports: number
}

export type OfflineQueueEntry = {
  id: number
  root_id: number
  item_relative_path: string
  slot: string
  source_name: string
  replace_relative_path: string | null
  expected_original_sha256: string | null
  sha256: string
  size_bytes: number
  state: 'pending' | 'error' | 'synced'
  last_error: string | null
  created_at: string
  synced_at: string | null
}

export type ImportPhotoResult = ItemDetail & {
  offline_queued?: boolean
  offline_queue_entry?: OfflineQueueEntry
}

export type RootExcludedFolder = { name: string; present: boolean; locked: boolean; excluded: boolean }
export type RootExclusionInfo = { root_id: number; saved: string[]; folders: RootExcludedFolder[] }

export type AppSettings = {
  theme: 'system' | 'light' | 'dark'
  thumbnail_quality: number
  slot_order: Record<string, string[]>
  quick_create: {
    category_code: string
    year: string
    period: string
    building: string
  }
  custom_slots: Record<string, string[]>
  auto_scan_on_start: boolean
  auto_scan_min_interval_minutes: number
  new_item_panel_open: boolean
  new_item_panel_collapsed: boolean
  ledger_list_collapsed: boolean
  ledger_page_size: 5 | 10 | 20
  excluded_root_folders: string[]
}

export type AppInfo = {
  version: string
  schema_version: number
  data_dir: string
  database_path: string
  cache_dir: string
  thumbnail_dir: string
  offline_dir: string
  backup_dir: string
  log_dir: string
  log_file: string
  log_size_bytes: number
  cache_size_bytes: number
  online_update_enabled: boolean
  online_update_reason: string
  online_update_installable: boolean
  online_update_install_reason: string
  online_update_repository: string
  last_update: UpdateTransactionStatus | null
}

export type UpdateTransactionStatus = {
  transaction_id: string | null
  phase: string | null
  target_version: string | null
  current_version: string | null
  created_at: string | null
  updated_at: string | null
  completed_at: string | null
  error: string | null
  rollback_error: string | null
  backup_path: string | null
  log_file: string | null
}

export type UpdateStatus = {
  current_version: string
  latest_version: string
  available: boolean
  signature_verified: boolean
  asset_name: string
  asset_size: number
  downloaded: boolean
  installable: boolean
  install_reason: string
  release_url: string
  notes: string
  asset_url?: string
}

export type UpdatePreparationPhase =
  | 'idle'
  | 'verifying_signature'
  | 'verifying_manifest'
  | 'downloading'
  | 'verifying_sha256'
  | 'self_test'
  | 'ready'
  | 'installing'
  | 'error'

export type UpdatePreparationStatus = {
  phase: UpdatePreparationPhase
  version: string | null
  message: string
  bytes_downloaded: number
  bytes_total: number | null
  percent: number | null
  error: string | null
  ready: boolean
  running: boolean
  update: UpdateStatus | null
}

export type UpdateInstallResult = {
  scheduled: boolean
  ready: boolean
  version: string
  transaction_id: string
  updater_pid: number
  backup_path: string
  log_path: string
  state_path: string
}

export type BackupRestoreResult = {
  restored: boolean
  snapshot_path: string
  counts: Record<string, number>
  source_app_version: string | null
}
