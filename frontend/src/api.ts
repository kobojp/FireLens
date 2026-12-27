import type {
  CategoryDefinition,
  ItemDetail,
  ItemFolderCreate,
  StructureFolderResult,
  OrganizerAnalysis,
  PhotoRecord,
  RenameExecutionResult,
  RenameHistoryRecord,
  PhotoRenamePreview,
  PhotoSlotTransferPreview,
  SlotTransferHistoryRecord,
  PhotoRenameResult,
  RenamePreview,
  AliasRecord,
  LedgerRecord,
  LedgerDetail,
  LedgerDeleteResult,
  LedgerImportPreview,
  ReconcileResult,
  RootRecord,
  RootExclusionInfo,
  QualityGallery,
  QualityJob,
  DuplicateJob,
  DuplicateGallery,
  DuplicateReadiness,
  DuplicateErrorInfo,
  SharedIssueStatus,
  SharedIssueConflict,
  SharedIssueBackup,
  ScanJobStatus,
  ScanSummary,
  TreeNode,
  RootStatus,
  OfflineQueueEntry,
  ImportPhotoResult,
  AppSettings,
  AppInfo,
  BackupRestoreResult,
  UpdatePreparationStatus,
  UpdateStatus,
  UpdateInstallResult,
  ItemFolderRenameResult,
  IssueLabel,
  ItemIssue,
  IssueStatistics,
  ExportSaveResult,
  PrivateDriveStatus,
  OAuthClientSettings,
  PrivateSheet,
  PrivateTab,
  PrivateValues,
  PrivateCopyInfo,
  PrivateCopyChunk,
  PrivateCellUpdate,
} from './types'

export class ApiError extends Error {
  status: number
  details: DuplicateErrorInfo | null

  constructor(status: number, message: string, details: DuplicateErrorInfo | null = null) {
    super(message)
    this.status = status
    this.details = details
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const detail = body?.detail
    const duplicate = detail && typeof detail === 'object' &&
      (detail.code === 'duplicate_photo' || detail.code === 'duplicate_index_required')
      ? detail as DuplicateErrorInfo : null
    const message = typeof detail === 'string' ? detail
      : duplicate?.message ?? `HTTP ${response.status}`
    throw new ApiError(response.status, message, duplicate)
  }
  return response.json() as Promise<T>
}

export type DeleteConfirmation = { name: string; preview_revision: string; delete_contents: boolean }

export type MoveDestination = { year: string, period: string, building: string }

export type DeviceMovePlan = {
  source: string
  target: string
  photos: number
  files: number
  revision?: string
  warning?: string
}

export const api = {
  settings: () => request<AppSettings>('/api/settings'),
  oauthClientSettings: () => request<OAuthClientSettings>('/api/google-oauth-settings'),
  saveOauthClientSecret: (secret: string) => request<OAuthClientSettings>('/api/google-oauth-settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_secret: secret }),
  }),
  clearOauthClientSecret: () => request<OAuthClientSettings>('/api/google-oauth-settings', {
    method: 'DELETE',
  }),
  privateDriveStatus: () => request<PrivateDriveStatus>('/api/private-drive/status'),
  privateDriveLogin: (edit = false) => request<{ started: boolean, message: string }>(
    '/api/private-drive/login' + (edit ? '?edit=true' : ''), {
    method: 'POST',
  }),
  privateDriveLogout: () => request<{ logged_out: boolean, remote_revocation_confirmed: boolean }>(
    '/api/private-drive/logout', { method: 'POST' },
  ),
  privateDriveSheets: () => request<PrivateSheet[]>('/api/private-drive/sheets'),
  privateDriveTabs: (sheetId: string) =>
    request<PrivateTab[]>(`/api/private-drive/sheets/${encodeURIComponent(sheetId)}/tabs`),
  privateDriveValues: (sheetId: string, tab: string, row = 1) =>
    request<PrivateValues>(
      `/api/private-drive/sheets/${encodeURIComponent(sheetId)}/values?${new URLSearchParams({
        tab, start_row: String(row),
      })}`,
    ),
  privateDriveCopyInfo: (sheetId: string, tab: string) =>
    request<PrivateCopyInfo>(
      '/api/private-drive/sheets/' + encodeURIComponent(sheetId) +
      '/copy-info?' + new URLSearchParams({ tab }),
    ),
  privateDriveCopyChunk: (
    sheetId: string, tab: string, startRow: number, endRow: number,
    startColumn: number, endColumn: number,
  ) => request<PrivateCopyChunk>(
    '/api/private-drive/sheets/' + encodeURIComponent(sheetId) +
    '/copy-chunk?' + new URLSearchParams({
      tab, start_row: String(startRow), end_row: String(endRow),
      start_column: String(startColumn), end_column: String(endColumn),
    }),
  ),
  openPrivateSheetInBrowser: (sheetId: string, tabId: number | null) =>
    request<{ opened: boolean }>(
      `/api/private-drive/sheets/${encodeURIComponent(sheetId)}/open`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tab_id: tabId }),
      },
    ),
  editPrivateCell: (sheetId: string, change: {
    tab: string, row: number, column: number, expected: string, value: string,
  }) => request<PrivateCellUpdate>(
    `/api/private-drive/sheets/${encodeURIComponent(sheetId)}/cell`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    },
  ),
  saveSettings: (settings: AppSettings) => request<AppSettings>('/api/settings', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
  }),
  appInfo: () => request<AppInfo>('/api/app-info'),
  checkUpdate: () => request<UpdateStatus>('/api/update/check'),
  downloadUpdate: (version: string) => request<UpdateStatus>('/api/update/download', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }),
  }),
  prepareUpdate: (version: string) => request<UpdatePreparationStatus>('/api/update/prepare', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }),
  }),
  updateProgress: () => request<UpdatePreparationStatus>('/api/update/progress'),
  installUpdate: (version: string) => request<UpdateInstallResult>('/api/update/install', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }),
  }),
  rootExclusionList: (rootId: number) => request<RootExclusionInfo>(`/api/roots/${rootId}/excluded-folders`),
  saveRootExclusions: (rootId: number, names: string[]) => request<{ root_id: number; saved: string[]; names: string[]; rescan_required: boolean }>(
    `/api/roots/${rootId}/excluded-folders`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ names }),
    }),
  updateRootSettings: (rootId: number, label: string, isCloudStream: boolean) => request<RootRecord>(`/api/roots/${rootId}/settings`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, is_cloud_stream: isCloudStream }),
  }),
  updateCategorySlots: (
    code: string, slots: string[], confirmUnmapped: boolean,
    slotOrder?: string[], customSlots?: string[], rules?: CategoryDefinition['slot_rules'],
  ) => request<CategoryDefinition>(
    `/api/categories/${encodeURIComponent(code)}/slots`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slots, confirm_unmapped: confirmUnmapped,
        slot_order: slotOrder, custom_slots: customSlots, slot_rules: rules }),
    },
  ),
  updateCategoryAliases: (code: string, aliases: Record<string, string>) => request<CategoryDefinition>(`/api/categories/${encodeURIComponent(code)}/aliases`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ aliases }),
  }),
  backupUrl: () => '/api/settings/backup',
  restoreBackup: (file: File) => {
    const form = new FormData(); form.append('file', file)
    return request<BackupRestoreResult>('/api/settings/restore', { method: 'POST', body: form })
  },
  listRoots: () => request<RootRecord[]>('/api/roots'),
  rootExclusions: (rootId: number) => request<{root_id: number; names: string[]}>(`/api/roots/${rootId}/excluded-folder-names`),
  addRoot: (path: string, label?: string) => request<RootRecord>('/api/roots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, label: label || undefined }),
  }),
  categories: () => request<CategoryDefinition[]>('/api/categories'),
  startScan: (rootId: number) => request<ScanJobStatus>(`/api/roots/${rootId}/scan`, { method: 'POST' }),
  scanStatus: (rootId: number) => request<ScanJobStatus>(`/api/roots/${rootId}/scan`),
  cancelScan: (rootId: number) => request<ScanJobStatus>(`/api/roots/${rootId}/scan/cancel`, { method: 'POST' }),
  tree: (rootId: number) => request<TreeNode[]>(`/api/roots/${rootId}/tree`),
  rootStatus: (rootId: number) => request<RootStatus>(`/api/roots/${rootId}/status`),
  offlineQueue: (rootId: number) => request<OfflineQueueEntry[]>(`/api/roots/${rootId}/offline-queue`),
  syncOffline: (rootId: number) => request<{ root_id: number; synced: number[]; failed: { id: number; error: string }[]; remaining: number }>(
    `/api/roots/${rootId}/offline-queue/sync`, { method: 'POST' },
  ),
  cacheThumbnails: (rootId: number) => request<{ root_id: number; created: number; failed: number }>(
    `/api/roots/${rootId}/cache/thumbnails`, { method: 'POST' },
  ),
  photos: (itemId: number) => request<PhotoRecord[]>(`/api/items/${itemId}/photos`),
  item: (itemId: number) => request<ItemDetail>(`/api/items/${itemId}`),
  treeFolder: (rootId: number, keys: string[], newName: string | null, revision?: string) =>
    request<{source: string; target: string | null; label: string | null; devices: number; photos: number; files: number; revision?: string}>(
      '/api/roots/' + rootId + '/tree/folder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys, new_name: newName, revision }),
      }),
  previewDeleteItem: (itemId: number, revision: string) => request<{ revision: string; system_files: string[] }>(
    '/api/items/' + itemId + '/delete-preview?revision=' + encodeURIComponent(revision), { cache: 'no-store' }),
  deleteItem: (itemId: number, revision: string, confirmation: DeleteConfirmation) =>
    request<{ status: string; deleted: boolean }>('/api/items/' + itemId + '?revision=' + encodeURIComponent(revision), {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(confirmation),
    }),
  confirmFolderIssue: (item: ItemDetail, previous: number | null) => request<ItemIssue>('/api/items/' + item.id + '/confirm-folder-issue', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: item.relative_path, previous_label_id: previous }),
  }),
  renameItemFolder: (itemId: number, newName: string, syncIssue = false, revision?: string) => request<ItemFolderRenameResult>(`/api/items/${itemId}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ new_name: newName, sync_issue: syncIssue, revision }),
  }),
  issueLabels: () => request<IssueLabel[]>('/api/issues/labels'),
  createIssueLabel: (name: string) => request<IssueLabel>('/api/issues/labels', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }),
  editIssueLabel: (id: number, patch: { name?: string; active?: boolean; sort_order?: number }) =>
    request<IssueLabel>(`/api/issues/labels/${id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  itemIssue: (id: number) => request<ItemIssue>(`/api/items/${id}/issue`),
  setItemIssue: (id: number, labelId: number | null) => request<ItemIssue>(`/api/items/${id}/issue`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label_id: labelId }),
  }),
  issueStatistics: (rootId?: number) => request<IssueStatistics>(
    `/api/issues/statistics${rootId === undefined ? '' : `?root_id=${rootId}`}`,
  ),
  createItem: (payload: ItemFolderCreate) => request<ItemDetail>('/api/items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  createYearFolder: (payload: { root_id: number, category_code: string, year: string }) =>
    request<StructureFolderResult>('/api/folders/year', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  createPeriodFolder: (payload: Omit<ItemFolderCreate, 'building' | 'code'> & { period: string }) => request<StructureFolderResult>('/api/folders/period', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  createBuildingFolder: (payload: Omit<ItemFolderCreate, 'code'>) => request<StructureFolderResult>('/api/folders/building', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  importPhoto: (itemId: number, slot: string, file: File, replacePhotoId?: number, allowDuplicate = false, revision?: string) => {
    const form = new FormData()
    form.append('file', file)
    const queryParams = new URLSearchParams()
    if (replacePhotoId !== undefined) queryParams.set('replace_photo_id', String(replacePhotoId))
    if (revision !== undefined) queryParams.set('revision', revision)
    if (allowDuplicate) queryParams.set('allow_duplicate', 'true')
    const query = queryParams.size ? `?${queryParams}` : ''
    return request<ImportPhotoResult>(`/api/items/${itemId}/slots/${encodeURIComponent(slot)}/photos${query}`, {
      method: 'POST',
      body: form,
    })
  },
  deletePhoto: (photoId: number, revision?: string) => request<ItemDetail>(
    '/api/photos/' + photoId + (revision === undefined ? '' : '?revision=' + encodeURIComponent(revision)), { method: 'DELETE' }),
  moveItemFolder: (itemId: number, revision: string, destination: MoveDestination, previewRevision?: string) =>
    request<DeviceMovePlan>('/api/items/' + itemId + '/move', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, ...destination, preview_revision: previewRevision }),
    }),
  openItemFolder: (itemId: number, revision: string) => request<{ opened: boolean }>(
    '/api/items/' + itemId + '/open-folder?revision=' + encodeURIComponent(revision), { method: 'POST' }),
  previewPhotoRename: (photoId: number, targetFilename: string, reason = '人工重新命名') => request<PhotoRenamePreview>(
    `/api/photos/${photoId}/rename/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_filename: targetFilename, reason }),
    },
  ),
  renamePhoto: (
    photoId: number, targetFilename: string, expectedSha256: string, reason = '人工重新命名',
  ) => request<PhotoRenameResult>(`/api/photos/${photoId}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_filename: targetFilename,
      expected_sha256: expectedSha256,
      reason,
    }),
  }),
  previewSlotTransfer: (photoId: number, targetSlot: string, targetPhotoId?: number | null) =>
    request<PhotoSlotTransferPreview>(`/api/photos/${photoId}/transfer/preview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_slot: targetSlot, target_photo_id: targetPhotoId ?? null }),
    }),
  executeSlotTransfer: (preview: PhotoSlotTransferPreview) =>
    request<PhotoSlotTransferPreview & { item: ItemDetail, transfer_log_id: number }>(`/api/photos/${preview.source_photo_id}/transfer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_slot: preview.target_slot, target_photo_id: preview.target_photo_id,
        expected_source_sha256: preview.source_sha256,
        expected_target_sha256: preview.target_sha256,
      }),
    }),
  recentSlotTransfers: (itemId: number) =>
    request<SlotTransferHistoryRecord[]>(`/api/items/${itemId}/slot-transfers`),
  undoSlotTransfer: (rootId: number, logId: number) =>
    request<{ reverted: boolean, transfer_log_id: number, item: ItemDetail }>(
      `/api/slot-transfers/${rootId}/undo/${logId}`, { method: 'POST' },
    ),
  reorderPhotos: (itemId: number, slot: string, photoIds: number[]) => request<ItemDetail>(`/api/items/${itemId}/slots/${encodeURIComponent(slot)}/reorder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ photo_ids: photoIds }),
  }),

  ledgers: () => request<LedgerRecord[]>('/api/ledgers'),
  ledger: (ledgerId: number) => request<LedgerDetail>(`/api/ledgers/${ledgerId}`),
  renameLedger: (ledgerId: number, name: string) => request<LedgerDetail>(`/api/ledgers/${ledgerId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }),
  deleteLedger: (ledgerId: number) => request<LedgerDeleteResult>(`/api/ledgers/${ledgerId}`, { method: 'DELETE' }),
  previewExcelLedger: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<LedgerImportPreview>('/api/ledgers/excel/preview', { method: 'POST', body: form })
  },
  importExcelLedger: (file: File, name?: string) => {
    const form = new FormData()
    form.append('file', file)
    const params = new URLSearchParams()
    if (name?.trim()) params.set('name', name.trim())
    const suffix = params.size ? `?${params.toString()}` : ''
    return request<LedgerRecord>(`/api/ledgers/excel${suffix}`, { method: 'POST', body: form })
  },
  previewTextLedger: (name: string, text: string) => request<LedgerImportPreview>('/api/ledgers/text/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, text }),
  }),
  importTextLedger: (name: string, text: string) => request<LedgerRecord>('/api/ledgers/text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, text }),
  }),
  aliases: () => request<AliasRecord[]>('/api/aliases'),
  saveAlias: (sourceValue: string, targetValue: string) => request<AliasRecord>('/api/aliases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source_value: sourceValue, target_value: targetValue, confirmed: true }),
  }),
  reconcile: (rootId: number, ledgerId: number, period?: string, categoryCode = 'extinguisher') => request<ReconcileResult>('/api/reconcile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ root_id: rootId, ledger_id: ledgerId, period: period || null, category_code: categoryCode }),
  }),
  setReshotMark: (rootId: number, ledgerId: number, categoryCode: string, deviceNo: string, marked: boolean) =>
    request<{ marked: boolean }>('/api/reconcile/reshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        root_id: rootId, ledger_id: ledgerId, category_code: categoryCode, device_no: deviceNo, marked,
      }),
    }),
  reconcileExportUrl: (rootId: number, ledgerId: number, format: 'csv' | 'xlsx', period?: string) => {
    const params = new URLSearchParams({ root_id: String(rootId), ledger_id: String(ledgerId), format })
    if (period) params.set('period', period)
    return `/api/reconcile/export?${params.toString()}`
  },
  saveReconcileExport: (rootId: number, ledgerId: number, format: 'csv' | 'xlsx', period?: string, categoryCode = 'extinguisher') =>
    request<ExportSaveResult>('/api/reconcile/export/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root_id: rootId, ledger_id: ledgerId, format, period: period || null, category_code: categoryCode }),
    }),
  saveIssueExport: (format: 'csv' | 'xlsx', filters: {
    root_id?: number, label_id?: number, building?: string,
    query?: string, expected_row_count: number,
  }) => request<ExportSaveResult>('/api/issues/export/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format, ...filters }),
  }),
  sharedIssueStatus: (rootId: number) =>
    request<SharedIssueStatus>('/api/issues/sync/' + rootId),
  configureSharedIssues: (rootId: number, enabled: boolean) =>
    request<SharedIssueStatus>('/api/issues/sync/' + rootId + '/configure', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }),
  runSharedIssueSync: (rootId: number) =>
    request<SharedIssueStatus>('/api/issues/sync/' + rootId + '/run', { method: 'POST' }),
  sharedIssueConflicts: (rootId: number) =>
    request<SharedIssueConflict[]>('/api/issues/sync/' + rootId + '/conflicts'),
  resolveSharedIssue: (rootId: number, key: string, eventId: string) =>
    request<SharedIssueStatus>('/api/issues/sync/' + rootId + '/resolve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, event_id: eventId }),
    }),
  sharedIssueBackups: (rootId: number) =>
    request<SharedIssueBackup[]>('/api/issues/sync/' + rootId + '/backups'),
  previewSharedIssueBackup: (rootId: number, backupId: string) =>
    request<SharedIssueBackup>('/api/issues/sync/' + rootId + '/backups/' + backupId),
  restoreSharedIssueBackup: (rootId: number, backupId: string) =>
    request<{ restored_locally: boolean, warning: string }>(
      '/api/issues/sync/' + rootId + '/backups/' + backupId + '/restore', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      }),
  recoverMissingSharedEvents: (rootId: number) =>
    request<{ restored: number, message: string }>(
      '/api/issues/sync/' + rootId + '/recover-shared', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      }),
  resumeSharedIssues: (rootId: number) =>
    request<SharedIssueStatus>('/api/issues/sync/' + rootId + '/resume', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    }),
  openExport: (token: string, mode: 'file' | 'folder') =>
    request<{ opened: boolean }>('/api/exports/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ open_token: token, mode }),
    }),
  saveQualityExport: (rootId: number, payload: {
    format: 'csv' | 'xlsx'; category: string; period: string; building: string;
    query: string; problem_only: boolean; status_filter: string;
    review_filter: string; sort_by: string;
  }) => request<ExportSaveResult>(`/api/quality/${rootId}/export/save`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  duplicateReadiness: (rootId: number) =>
    request<DuplicateReadiness>(`/api/duplicates/${rootId}/readiness`),
  duplicateGallery: (rootId: number, params: URLSearchParams) =>
    request<DuplicateGallery>(`/api/duplicates/${rootId}?${params}`),
  duplicateScan: (rootId: number, full: boolean) =>
    request<DuplicateJob>(`/api/duplicates/${rootId}/scan`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full }),
    }),
  duplicateScanStatus: (rootId: number) =>
    request<DuplicateJob>(`/api/duplicates/${rootId}/scan`),
  duplicateCancel: (rootId: number) =>
    request<DuplicateJob>(`/api/duplicates/${rootId}/scan/cancel`, { method: 'POST' }),
  reviewDuplicate: (rootId: number, sha256: string, paths: string[], allowed: boolean) =>
    request<{ allowed: boolean }>('/api/duplicates/' + rootId + '/pair', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha256, paths, allowed }),
    }),
  duplicateSaveExport: (rootId: number, format: 'csv' | 'xlsx', category: string, query: string, review = '') =>
    request<ExportSaveResult>(`/api/duplicates/${rootId}/export/save`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format, category, query, review }),
    }),
  qualityGallery: (rootId: number, params: URLSearchParams) =>
    request<QualityGallery>(`/api/quality/${rootId}?${params}`),
  qualitySettings: (rootId: number) =>
    request<{ root_id: number, sensitivity: number }>(`/api/quality/${rootId}/settings`),
  saveQualitySettings: (rootId: number, sensitivity: number) =>
    request<{ root_id: number, sensitivity: number }>(`/api/quality/${rootId}/settings`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sensitivity }),
    }),
  qualityScan: (rootId: number, full: boolean, category: string, period: string) =>
    request<QualityJob>(`/api/quality/${rootId}/scan`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full, category, period }),
    }),
  qualityScanStatus: (rootId: number) =>
    request<QualityJob>(`/api/quality/${rootId}/scan`),
  cancelQualityScan: (rootId: number) =>
    request<QualityJob>(`/api/quality/${rootId}/scan/cancel`, { method: 'POST' }),
  reviewQualityPhoto: (photoId: number, review: string) =>
    request<{ photo_id: number, review: string }>(`/api/quality/photos/${photoId}/review`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ review }),
    }),
  organizer: (rootId: number) => request<OrganizerAnalysis>(`/api/organizer/${rootId}`),
  previewRenames: (rootId: number, candidateIds: string[]) => request<RenamePreview>(
    `/api/organizer/${rootId}/rename/preview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_ids: candidateIds }),
    },
  ),
  executeRenames: (rootId: number, candidateIds: string[]) => request<RenameExecutionResult>(
    `/api/organizer/${rootId}/rename`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_ids: candidateIds }),
    },
  ),
  organizerHistory: (rootId: number) => request<RenameHistoryRecord[]>(`/api/organizer/${rootId}/history`),
  undoRename: (rootId: number, logId: number) => request<RenameHistoryRecord>(`/api/organizer/${rootId}/undo/${logId}`, { method: 'POST' }),
  photoUrl: (photo: PhotoRecord) => `/api/photos/${photo.id}/content?v=${photo.mtime_ns}`,
  thumbnailUrl: (photo: PhotoRecord) => `/api/photos/${photo.id}/thumbnail?v=${photo.mtime_ns}`,
}
