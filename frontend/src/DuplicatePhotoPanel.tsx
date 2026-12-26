import { DuplicateCompare } from './DuplicateCompare'
import { confirmDialog } from './AppDialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { qualityProgress } from './qualityProgress'
import { api } from './api'
import { InspectorImageViewer } from './InspectorImageViewer'
import type {
  ItemDetail, CategoryDefinition, DuplicateGroup, DuplicatePhotoRecord, DuplicateGallery, DuplicateJob, RootRecord,
} from './types'

type Props = {
  rootId: number | null
  roots: RootRecord[]
  indexing?: boolean
  directPhase?: 'starting' | 'running' | 'done'
  onRootChange?: (id: number) => void
  onOpenItem?: (rootId: number, itemId: number) => void
  onItemChanged?: (item: ItemDetail) => void
  slotOrder?: Record<string, string[]>
  isActive?: boolean
  guideTicket?: number | null
  guideHasPendingPaste?: boolean
  onGuideFinish?: () => void
  onGuideCancel?: () => void
}

function deviceKey(photo: DuplicatePhotoRecord) {
  const code = photo.code?.normalize('NFKC').trim().toUpperCase()
    .replace(/\s*-\s*/g, '-').replace(/^(.+?)\s*\([^()]+\)$/, '$1')
  return JSON.stringify([photo.category_code, code])
}

function devicePhotoSummary(group: DuplicateGroup) {
  if (group.device_count < 2 || group.remaining_pairs === 0) return null

  // Count partners per photo without generating every possible pair in a large group.
  const keys = new Map(group.photos.map(p => [p.relative_path, deviceKey(p)]))
  const counts = new Map<string, number>()
  for (const key of keys.values()) counts.set(key, (counts.get(key) ?? 0) + 1)
  if (counts.size < 2) return null
  const approved = new Map<string, number>()
  for (const [a, b] of group.allowed_pairs ?? []) {
    if (keys.get(a) === keys.get(b)) continue
    approved.set(a, (approved.get(a) ?? 0) + 1)
    approved.set(b, (approved.get(b) ?? 0) + 1)
  }
  const pending = group.photos.filter(({ relative_path: path }) =>
    group.photos.length - counts.get(keys.get(path)!)! > (approved.get(path) ?? 0))
  if (!pending.length) return null

  const [a, b] = pending
  const labels = pending.slice(0, 4).map(p => `${p.category} ${p.code}「${p.slot || p.filename}」`)
  return pending.length === 2 && a.category_code === b.category_code && a.slot && a.slot === b.slot
    ? `${a.category} ${a.code}、${b.code} 的「${a.slot}」照片相同`
    : labels.join('、') + (pending.length > 4 ? `等 ${pending.length} 張照片相同` : ' 的照片相同')
}

export function PairReview({ group, onReview, busy }: {
  group: DuplicateGroup; onReview: (paths: string[], allowed: boolean) => void; busy: boolean
}) {
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const source = group.photos.find(p => p.relative_path === first)
  const others = group.photos.filter(p => p.item_id !== source?.item_id)
  const pairs = group.allowed_pairs ?? []
  const alreadyAllowed = pairs.some(pair => pair.includes(first) && pair.includes(second))
  const same = group.device_count < group.count
  const summary = devicePhotoSummary(group)
  return <section className="pair-review">
    {summary && <div className="device-photo-warning">
      <strong>不同設備使用同一張照片</strong>
      <span>{summary}，請核對是否放錯。</span>
    </div>}
    {same && <strong>同資料夾內照片相同</strong>}
    {!summary && group.device_count > 1 && <strong>不同資料夾照片相同</strong>}
    <span>共 {group.device_count} 個資料夾，{group.remaining_pairs ?? 0} 組配對待確認</span>
    {same && <div>同資料夾的照片請核對檔名與槽位，不能設為例外。</div>}
    {pairs.map(pair => <div className="pair-approved" key={JSON.stringify(pair)}>
      <strong>已允許</strong> {pair[0]} ↔ {pair[1]}{' '}
      <button type="button" disabled={busy} onClick={() => onReview(pair, false)}>撤銷例外</button>
    </div>)}
    {group.device_count > 1 && <details>
      <summary>設定兩個資料夾共用的照片</summary>
      <p>只標記選定的兩個檔案。其他配對仍須確認，貼上照片時也會繼續提醒。</p>
      <label>第一張<select value={first} disabled={busy} onChange={e => { setFirst(e.target.value); setSecond('') }}>
        <option value="">選擇照片</option>
        {group.photos.map(p => <option key={p.photo_id}>{p.relative_path}</option>)}
      </select></label>
      <label>另一資料夾<select value={second} disabled={!source || busy} onChange={e => setSecond(e.target.value)}>
        <option value="">選擇相同照片</option>
        {others.map(p => <option key={p.photo_id}>{p.relative_path}</option>)}
      </select></label>
      <button type="button" disabled={!source || !others.some(p => p.relative_path === second) || busy || alreadyAllowed}
        onClick={() => onReview([first, second], true)}>{alreadyAllowed ? '已允許' : '允許這兩張共用'}</button>
    </details>}
  </section>
}

export function DuplicatePhotoPanel({
  rootId, roots, indexing, directPhase, onRootChange, onItemChanged, slotOrder, isActive = true, guideTicket, onGuideFinish, onGuideCancel,
  guideHasPendingPaste = true,
}: Props) {
  const [compare, setCompare] = useState<{
    rootId: number; group: DuplicateGroup; index: number; photoId: number; total: number
  } | null>(null)
  const [categories, setCategories] = useState<CategoryDefinition[]>([])
  const [category, setCategory] = useState('')
  const [review, setReview] = useState('')
  const [savingPair, setSavingPair] = useState(false)
  const requestId = useRef(0)
  const [query, setQuery] = useState('')
  const [manualFull, setManualFull] = useState<boolean | null>(null)
  const [offset, setOffset] = useState(0)
  const currentOffset = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)
  const [gallery, setGallery] = useState<DuplicateGallery | null>(null)
  const [job, setJob] = useState<DuplicateJob | null>(null)
  const running = job?.state === 'running'
  const queued = running && job.phase === 'queued'
  const suggestedFull = gallery?.indexed === 0
  const full = running ? job.full : manualFull ?? suggestedFull
  const [now, setNow] = useState(() => Date.now() / 1000)
  const [starting, setStarting] = useState(false)
  const startingRef = useRef(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<number | null>(null)
  const [guideStarted, setGuideStarted] = useState(false)
  const scanButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (guideTicket == null) return
    setGuideStarted(false)
    setManualFull(null)
    scanButtonRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [guideTicket])
  useEffect(() => {
    if (guideTicket != null && running) setGuideStarted(true)
  }, [guideTicket, running])
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null)
  const [saved, setSaved] = useState<{
    filename: string; path: string; open_token: string
  } | null>(null)
  const [exportMessage, setExportMessage] = useState('')
  useEffect(() => { setPreview(null) }, [rootId, category, query, review, offset])

  useEffect(() => {
    if (!isActive) setPreview(null)
    setCompare(null)
  }, [isActive, rootId, category, query, review])

  useEffect(() => {
    void api.categories().then(setCategories).catch(() => undefined)
  }, [])

  const refresh = useCallback(async (target = currentOffset.current) => {
    if (rootId === null) return
    const id = ++requestId.current
    setRefreshing(true)
    try {
      const load = (start: number) => api.duplicateGallery(rootId, new URLSearchParams({
        category, query, review, limit: '20', offset: String(start),
      }))
      let data = await load(target)
      if (id !== requestId.current) return
      if (target && !data.groups.length) {
        target = 0
        if (data.total) data = await load(0)
        if (id !== requestId.current) return
      }
      if (currentOffset.current !== target) listRef.current?.scrollIntoView?.({ block: 'start' })
      currentOffset.current = target
      setOffset(target)
      setGallery(data)
      setError('')
    } catch (err) {
      if (id === requestId.current) setError(err instanceof Error ? err.message : '無法讀取重複清單')
    } finally { if (id === requestId.current) setRefreshing(false) }
  }, [rootId, category, query, review])

  async function reviewPair(group: DuplicateGroup, paths: string[], allowed: boolean) {
    if (rootId === null || savingPair) return
    const id = requestId.current
    if (!await confirmDialog((allowed ? '允許以下兩張照片共用？' : '撤銷以下配對的例外？') + '\n' + paths.join('\n') + '\n貼上時仍會提醒。')) return
    if (id !== requestId.current) return
    setSavingPair(true)
    try {
      await api.reviewDuplicate(rootId, group.sha256, paths, allowed)
      if (id === requestId.current) await refresh()
    } catch (err) { if (id === requestId.current) setError(String(err)) }
    finally { setSavingPair(false) }
  }

  const manualRefreshBusy = useRef(false)
  async function manualRefresh() {
    if (rootId === null || manualRefreshBusy.current) return
    manualRefreshBusy.current = true
    try { await refresh() }
    finally { manualRefreshBusy.current = false }
  }

  useEffect(() => {
    currentOffset.current = 0
    setOffset(0)
    setGallery(null)
    setSaved(null)
    setError('')
    setExportMessage('')
    setRefreshing(false)
    void refresh(0)
    return () => { requestId.current++ }
  }, [refresh])

  const previousIndexing = useRef(indexing)
  useEffect(() => {
    if (previousIndexing.current && !indexing && !running && !starting) void refresh()
    previousIndexing.current = indexing
  }, [indexing, refresh, running, starting])

  const directRunning = directPhase === 'running'
  const directActive = directRunning || directPhase === 'starting'
  const previousDirect = useRef(directPhase)
  useEffect(() => {
    if (directPhase === 'done' && previousDirect.current !== 'done') void refresh()
    previousDirect.current = directPhase
  }, [directPhase, refresh])

  const statusId = useRef(0)
  const receiveJob = useCallback((value: DuplicateJob) => {
    setJob(value)
    setNow(Date.now() / 1000)
    if (value.state !== 'running') {
      setManualFull(null)
      void refresh()
    }
  }, [refresh])

  useEffect(() => {
    const id = ++statusId.current
    setJob(null)
    setManualFull(null)
    if (rootId === null) return
    void api.duplicateScanStatus(rootId).then(value => {
      if (id === statusId.current) setJob(value)
    }).catch(err => { if (id === statusId.current) setError(String(err)) })
    return () => { statusId.current++ }
  }, [rootId, directRunning])

  useEffect(() => {
    if (rootId === null || !running || (directRunning && !isActive)) return
    let alive = true
    let timer: number
    async function poll(id: number) {
      const version = statusId.current
      try {
        const value = await api.duplicateScanStatus(id)
        if (!alive) return
        if (version === statusId.current) {
          receiveJob(value)
          if (value.state !== 'running') return
        }
      } catch (err) {
        if (alive && version === statusId.current) setError(String(err))
      }
      if (alive) timer = window.setTimeout(() => void poll(id), 800)
    }
    timer = window.setTimeout(() => void poll(rootId), 800)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [rootId, running, receiveJob, directRunning, isActive])

  async function startScan() {
    if (rootId === null || !gallery || startingRef.current || running || directActive) return
    const current = statusId.current
    if (full && !await confirmDialog('完整模式會重新讀取所有安全本機圖片並計算 SHA-256，確定開始？')) return
    if (current !== statusId.current || startingRef.current) return
    const id = ++statusId.current
    startingRef.current = true
    setStarting(true)
    setError('')
    try {
      const value = await api.duplicateScan(rootId, full)
      if (id !== statusId.current) return
      receiveJob(value)
      if (guideTicket != null) setGuideStarted(true)
    } catch (err) {
      if (id === statusId.current) setError(err instanceof Error ? err.message : '重複掃描無法開始')
    } finally { startingRef.current = false; setStarting(false) }
  }

  async function cancelScan() {
    if (rootId === null || !running || job.cancel) return
    const id = ++statusId.current
    try {
      const value = await api.duplicateCancel(rootId)
      if (id !== statusId.current) return
      if (value.state !== 'running') receiveJob(value)
      else setJob(previous => previous?.state === 'running' ? value : previous)
    } catch (err) {
      if (id === statusId.current) setError(String(err))
    }
  }

  async function browserDownload(format: 'csv' | 'xlsx') {
    if (rootId === null) return
    const params = new URLSearchParams({ fmt: format, category, query, review })
    const response = await fetch(`/api/duplicates/${rootId}/export?${params}`)
    if (!response.ok) throw new Error('下載失敗：HTTP ' + response.status)
    const url = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')
    link.href = url
    link.download = `FireLens-duplicates.${format}`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10000)
  }

  async function exportResults(format: 'csv' | 'xlsx') {
    if (rootId === null || exporting) return
    setExporting(format)
    setSaved(null)
    setExportMessage('')
    try {
      if ('pywebview' in window) {
        const output = await api.duplicateSaveExport(rootId, format, category, query, review)
        setSaved(output)
        setExportMessage('匯出成功：' + output.filename)
      } else {
        await browserDownload(format)
        setExportMessage('已送出下載：FireLens-duplicates.' + format)
      }
    } catch (err) {
      setExportMessage('匯出失敗：' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setExporting(null)
    }
  }

  const hashing = running && job.phase === 'hashing'
  const progress = hashing ? qualityProgress(job, now) : null
  const percent = progress?.percent == null ? null : Math.min(99, progress.percent)
  const filters = [['', '全部'], ['pending', '待確認'], ['same', '同資料夾'],
    ['cross', '不同資料夾'], ['mixed', '混合'], ['allowed', '已允許']]

  const images = (gallery?.groups ?? []).flatMap(group => group.photos.map(photo => ({
    id: photo.photo_id, filename: photo.filename,
    title: `${photo.category} · ${photo.code} · ${photo.filename}`,
    subtitle: `${photo.year}／${photo.period} · ${photo.building} · ${photo.slot || '未對應'}`,
    path: photo.relative_path,
    src: `/api/photos/${photo.photo_id}/content?v=${photo.mtime_ns}`,
  })))
  const visiblePreviewId = isActive && images.some(image => image.id === preview) ? preview : null

  const guideComplete = guideTicket != null && guideStarted && job?.state === 'completed'
  const guideRunning = guideTicket != null && guideStarted && job?.state === 'running'

  return (
    <section className="duplicates-panel" aria-label="跨設備重複圖片檢查">
      <div className="panel-title">
        <h2>重複照片</h2>
        <span>最近完成重複掃描：{gallery?.last_scan_at
          ? new Date(gallery.last_scan_at * 1000).toLocaleString('zh-TW', { hour12: false })
          : '尚無時間紀錄'}</span>
        <div className="quality-export-actions" role="group" aria-label="匯出重複圖片清單">
          <button type="button" className="quality-action quality-action-csv"
            disabled={rootId === null || Boolean(exporting)} onClick={() => void exportResults('csv')}>
            {exporting === 'csv' ? 'CSV 匯出中…' : '匯出 CSV'}
          </button>
          <button type="button" className="quality-action quality-action-excel"
            disabled={rootId === null || Boolean(exporting)} onClick={() => void exportResults('xlsx')}>
            {exporting === 'xlsx' ? 'Excel 匯出中…' : '匯出 Excel'}
          </button>
        </div>
      </div>
      {guideTicket != null && (
        <aside className="scan-guide-banner" role="status" aria-live="polite" aria-label="重複掃描操作引導">
          <div className="scan-guide-heading">
            <strong>🧭 任務引導：建立重複照片索引</strong>
            <button type="button" onClick={onGuideCancel}>關閉引導</button>
          </div>
          <ol>
            <li className="scan-guide-completed">第 1 步：已進入「重複照片」</li>
            <li className={guideStarted ? 'scan-guide-completed' : 'scan-guide-current'}>
              第 2 步：{guideStarted ? '已按下開始掃描' : '請按下面發光框的「開始重複掃描」按鈕'}
            </li>
            <li className={guideComplete ? 'scan-guide-completed' : guideRunning ? 'scan-guide-current' : ''}>
              第 3 步：{guideComplete ? (guideHasPendingPaste ? '掃描完成，可以返回照片牆重新嘗試貼上' : '掃描完成，可以返回照片牆開始工作') :
                guideRunning ? '掃描進行中，請等待完成，勿關閉程式' : '掃描完成後再返回照片牆'}
            </li>
          </ol>
          {guideComplete && <button type="button" className="scan-guide-finish"
            onClick={onGuideFinish}>{guideHasPendingPaste ? '完成任務，返回照片牆重新貼上 →' : '完成任務，返回照片牆 →'}</button>}
          {guideStarted && ['failed', 'cancelled', 'error'].includes(job?.state ?? '') && (
            <p className="quality-flag">掃描未完成：請查看下方錯誤／取消原因，重新按「開始重複掃描」。</p>
          )}
          <p className="help-text">{guideHasPendingPaste ? '未完成掃描前，原本的照片不會被偷偷儲存，也不會自動下載雲端佔位檔。' : '掃描只讀取可安全使用的本機照片，不會自動下載雲端佔位檔。'}</p>
        </aside>
      )}
      <div className="quality-toolbar">
        {onRootChange && <label>照片來源
          <select value={rootId ?? ''} disabled={guideTicket != null || starting}
            onChange={event => onRootChange(Number(event.target.value))}>
            {roots.map(root => <option key={root.id} value={root.id}>{root.label}</option>)}
          </select>
        </label>}
        <label>設備類別
          <select value={category} onChange={e => { setCategory(e.target.value) }}>
            <option value="">所有類別</option>
            {categories.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
        <label>設備編號搜尋
          <input value={query} placeholder="例如：三-07-25" onChange={e => {
            setQuery(e.target.value)
          }} />
        </label>
        <label>掃描模式
          <select value={full ? 'full' : 'incremental'} disabled={running || directActive || starting || !gallery}
            onChange={e => setManualFull(e.target.value === 'full')}>
            <option value="incremental">增量掃描{gallery && !running && !suggestedFull && '（建議）'}</option>
            <option value="full">完整掃描{!running && suggestedFull && '（建議）'}</option>
          </select>
        </label>
        <button type="button" ref={scanButtonRef}
          className={`quality-action quality-action-scan${guideTicket != null && !guideStarted ? ' scan-guide-target' : ''}`}
          onClick={() => void startScan()}
          disabled={rootId === null || !gallery || starting || running || directActive}>
          {queued ? '等待索引完成…' : starting || running || directActive ? '掃描中…' : indexing ? '排隊開始重複掃描' : '▶ 開始重複掃描'}
        </button>
        <button type="button" className="quality-action quality-action-cancel" disabled={!running || job.cancel}
          onClick={() => void cancelScan()}>
          {running && job.cancel ? '取消中…' : queued ? '取消排隊' : '取消掃描'}
        </button>
        <button type="button" className="quality-action quality-action-refresh" disabled={refreshing || rootId === null} onClick={() => void manualRefresh()}>{refreshing ? '整理中…' : '↻ 重新整理清單'}</button>
      </div>
      {!running && !starting && gallery && <p className="help-text">
        {indexing && '正在建立照片索引，可先排隊。'}
        {suggestedFull
          ? '沒有可沿用的指紋，建議完整掃描。'
          : <>可沿用 {gallery.indexed} 張照片的指紋，增量掃描只計算新增或變更的照片。</>}
        同一來源跨設備比對，僅讀取本機照片。在檔案總管異動後請重新掃描。
      </p>}
      {job && job.state !== 'idle' && !starting && (!indexing || running || job.state === 'cancelled') && (
        <div className="quality-progress" role="status" aria-live="polite">
          <div className="quality-progress-heading">
            <strong>{running
              ? queued ? '已排隊，照片索引成功後接續比對' : hashing ? '正在比對 SHA-256…' : '正在更新照片索引…'
              : job.state === 'completed' ? '重複檢查完成'
                : job.state === 'cancelled' ? '已取消掃描' : '掃描失敗'}</strong>
            {percent !== null && <strong>{percent}%</strong>}
          </div>
          {percent !== null && <div className="quality-progress-track" role="progressbar" aria-label="重複照片掃描進度"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div style={{ width: percent + '%' }} />
          </div>}
          {(hashing || !running) && job.total > 0 && <div className="quality-progress-details">
            <span>完成 <b>{job.done}</b>／{job.total} 張</span>
            {hashing && <span>剩餘 {Math.max(0, job.total - job.done)} 張</span>}
            <span>新計算 {job.analyzed} · 沿用 {job.cached} · 未檢查 {job.skipped}</span>
            {progress?.remaining.startsWith('約') && <span>預估剩餘{progress.remaining}</span>}
          </div>}
          {job.error && <p className="quality-flag">{job.error}</p>}
        </div>
      )}
      {error && <p role="alert" className="error-banner">{error}</p>}
      {exportMessage && (
        <div className="quality-export-result" role="status">
          <strong>{exportMessage}</strong>
          {saved && <div className="quality-export-open">
            <span>{saved.path}</span>
            <button type="button" onClick={() => void api.openExport(saved.open_token, 'file').catch(e => setError(String(e)))}>開啟檔案</button>
            <button type="button" onClick={() => void api.openExport(saved.open_token, 'folder').catch(e => setError(String(e)))}>開啟所在資料夾</button>
          </div>}
        </div>
      )}
      <div className="quality-mode-switch" role="group" aria-label="重複情況">
        {filters.map(([value, label]) => <button key={value} type="button"
          aria-pressed={review === value} className={review === value ? 'active' : ''}
          onClick={() => setReview(value)}>{label}</button>)}
        {running && <span>以下為上次清單，掃描結束後更新</span>}
      </div>
      <div className="quality-stats" aria-label="重複照片統計">
        <div><span>重複群組</span><strong>{gallery?.total ?? 0} <small>組</small></strong></div>
        <div><span>待確認</span><strong>{gallery?.pending_groups ?? 0} <small>組</small></strong></div>
        <div><span>涉及設備</span><strong>{gallery?.total_devices ?? 0} <small>台</small></strong></div>
        <div><span>重複照片</span><strong>{gallery?.total_photos ?? 0} <small>張</small></strong></div>
      </div>
      {!running && !starting && !refreshing && !!(gallery?.pending || gallery?.skipped) && (
        <p className="quality-flag" role="status">
          尚有 {gallery.pending} 張待建立或更新指紋，{gallery.skipped} 張雲端未下載或無法安全讀取。清單未涵蓋這些照片。
        </p>
      )}
      <div className="duplicates-group-list" ref={listRef} aria-busy={refreshing}>
        {(gallery?.groups ?? []).map((group, index) => (
          <article className="quality-card" key={group.sha256}>
            <header>
              <strong>重複群組 #{offset + index + 1}</strong>
              <span>{group.count} 張照片 · {group.device_count} 台設備</span>
              <small>SHA-256：{group.sha256.slice(0, 24)}…</small>
            </header>
            <PairReview group={group} busy={savingPair || refreshing || job?.state === 'running'}
              onReview={(paths, allowed) => void reviewPair(group, paths, allowed)} />
            <div className="duplicates-photo-grid">
              {group.photos.map(photo => (
                <div className="duplicates-photo" key={photo.item_id + ":" + photo.photo_id}>
                  <button type="button" className="duplicates-image-button"
                    onClick={() => setPreview(photo.photo_id)} title={'放大 ' + photo.filename}>
                    <img loading="lazy" decoding="async" alt={photo.filename}
                      src={`/api/photos/${photo.photo_id}/thumbnail?v=${photo.mtime_ns}`} />
                  </button>
                  <strong>{photo.category} · {photo.code}</strong>
                  <small>{photo.year}／{photo.period} · {photo.building}</small>
                  <small>{photo.slot || '未對應'}／{photo.filename}</small>
                  <small title={photo.relative_path}>{photo.relative_path}</small>
                  <button type="button" disabled={refreshing || savingPair} onClick={() => {
                    if (rootId !== null && gallery) setCompare({
                      rootId, group, index: offset + index, photoId: photo.photo_id, total: gallery.total,
                    })
                  }}>查看設備照片</button>
                </div>
              ))}
            </div>
          </article>
        ))}
        {!running && gallery && !gallery.groups.length && (
          <p className="help-text">目前沒有已確認的重複群組。若尚未掃描或存在待檢查照片，不代表全部沒有重複。</p>
        )}
      </div>
      <div className="quality-pagination">
        <button type="button" disabled={refreshing || savingPair || !offset} onClick={() => void refresh(Math.max(0, offset - 20))}>上一頁</button>
        <span role="status">
          {!!gallery?.total && <>第 {offset / 20 + 1}／{Math.ceil(gallery.total / 20)} 頁 · </>}
          {gallery?.total ? offset + 1 : 0}–{Math.min(offset + 20, gallery?.total ?? 0)}／{gallery?.total ?? 0}
          {refreshing && ' · 載入中…'}
        </span>
        <button type="button" disabled={refreshing || savingPair || offset + 20 >= (gallery?.total ?? 0)}
          onClick={() => void refresh(offset + 20)}>下一頁</button>
      </div>
      {compare && isActive && compare.rootId === rootId && <DuplicateCompare
        initial={compare} category={category} query={query} review={review} slotOrder={slotOrder}
        scanning={indexing || directActive || starting || job?.state === 'running'}
        onClose={() => setCompare(null)} onChanged={updated => {
          if (updated) onItemChanged?.(updated)
          void refresh()
        }} />}
      <InspectorImageViewer images={images} activeId={visiblePreviewId}
        onSelect={setPreview} onClose={() => setPreview(null)} />
    </section>
  )
}
