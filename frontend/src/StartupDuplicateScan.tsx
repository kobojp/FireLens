import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { api } from './api'
import { AppConfirmDialog } from './AppConfirmDialog'
import { confirmDialog } from './AppDialog'
import { qualityProgress } from './qualityProgress'
import type { DuplicateJob, DuplicateReadiness } from './types'

export type DirectScan = { request: Promise<DuplicateJob>; phase: 'starting' | 'running' | 'done' }

export function StartupScanPrompt({ readiness, label, onCancel, onStart }: {
  readiness: DuplicateReadiness; label: string; onCancel: () => void; onStart: (full: boolean) => void
}) {
  const suggestedFull = readiness.total === readiness.pending + readiness.cloud_placeholder
  const [full, setFull] = useState(suggestedFull)
  const confirming = useRef(false)
  async function start() {
    if (confirming.current) return
    confirming.current = true
    if (full && !await confirmDialog('完整模式會重新讀取所有安全本機圖片並計算 SHA-256，確定開始？')) {
      confirming.current = false
      return
    }
    onStart(full)
  }
  return <AppConfirmDialog title="貼圖前，先完成重複照片掃描" cancelLabel="稍後再說"
    confirmLabel="開始重複掃描" onCancel={onCancel} onConfirm={() => void start()}>
    <p>「<b>{label}</b>」有 <b>{readiness.pending}</b> 張本機照片需要更新指紋。掃描後，貼上時就能比對是否重複。</p>
    <label className="startup-scan-mode">掃描模式
      <select value={full ? 'full' : 'incremental'} onChange={event => setFull(event.target.value === 'full')}>
        <option value="incremental">增量掃描{!suggestedFull && '（建議）'}</option>
        <option value="full">完整掃描{suggestedFull && '（建議）'}</option>
      </select>
    </label>
    <small>掃描時可繼續瀏覽照片，進度顯示在右下角。雲端未下載的照片會略過。</small>
  </AppConfirmDialog>
}

export function FloatingScan({ id, label, request, visible, onPhase, onDismiss }: {
  id: number; label: string; request: Promise<DuplicateJob>; visible: boolean
  onPhase: (phase: 'running' | 'done', completed: boolean) => void; onDismiss: () => void
}) {
  const [job, setJob] = useState<DuplicateJob | null>(null)
  const [failure, setFailure] = useState('')
  const [retrying, setRetrying] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState(false)
  const report = useEffectEvent(onPhase)
  const dismiss = useEffectEvent(onDismiss)
  useEffect(() => {
    let alive = true
    let timer: number
    async function monitor() {
      let value: DuplicateJob
      try {
        value = await request
      } catch (err) {
        if (!alive) return
        setFailure(err instanceof Error && err.message ? err.message : '重複掃描無法開始')
        report('done', false)
        return
      }
      if (!alive) return
      if (value.state === 'running') report('running', false)
      function receive(next: DuplicateJob) {
        if (!alive) return
        setRetrying(false)
        setJob(next)
        if (next.state === 'running') timer = window.setTimeout(poll, 800)
        else report('done', next.state === 'completed')
      }
      async function poll() {
        try {
          receive(await api.duplicateScanStatus(id))
        } catch {
          if (!alive) return
          setRetrying(true)
          timer = window.setTimeout(poll, 1600)
        }
      }
      receive(value)
    }
    void monitor()
    return () => { alive = false; window.clearTimeout(timer) }
  }, [id, request])

  async function cancel() {
    setCancelling(true)
    setCancelError(false)
    // Only the status poll decides when the job has actually stopped.
    try { await api.duplicateCancel(id) }
    catch { setCancelError(true); setCancelling(false) }
  }

  const running = !failure && (!job || job.state === 'running')
  const complete = job?.state === 'completed'
  const clean = complete && !job.skipped && !job.pending
  useEffect(() => {
    if (!clean || !visible) return
    const timer = window.setTimeout(() => dismiss(), 5000)
    return () => window.clearTimeout(timer)
  }, [clean, visible])
  if (!visible) return null
  const stopping = cancelling || job?.cancel
  const progress = running && job?.phase === 'hashing' ? qualityProgress(job, Date.now() / 1000) : null
  const percent = progress?.percent == null ? undefined : Math.min(99, progress.percent)
  const status = !running ? complete ? '掃描完成' : job?.state === 'cancelled' ? '已取消掃描' : '掃描失敗'
    : stopping ? '正在取消…' : retrying ? '暫時無法讀取進度，正在重試…' : !job ? '正在啟動掃描…'
    : job.phase === 'queued' ? '排隊中，等待照片索引完成…'
    : progress ? '正在比對照片指紋…' : '正在讀取照片資料夾…'
  return <aside className="floating-scan" aria-label="重複掃描進度">
    <header><strong>重複照片掃描</strong>
      {running ? <button type="button" disabled={!job || stopping} onClick={() => void cancel()}>取消掃描</button>
        : <button type="button" onClick={onDismiss}>關閉</button>}
    </header>
    <small>{label}</small>
    <div role="status">{status} {percent !== undefined && !retrying && <b>{percent}%</b>}</div>
    {running && <progress max={100} value={retrying ? undefined : percent} aria-label="比對進度" />}
    {job && (progress || complete) && <small>已處理 {job.done}／{job.total} 張 · 沿用 {job.cached} 張
      {progress?.remaining.startsWith('約') && !retrying && !stopping && <> · 剩餘{progress.remaining}</>}
    </small>}
    {complete && !clean && <small>未檢查 {job.skipped} 張，待更新 {job.pending} 張。請確認照片可在本機讀取後再掃描。</small>}
    {running && stopping && retrying && <small>暫時無法讀取進度，正在重試…</small>}
    {running && cancelError && <small role="alert">取消失敗，請重試。</small>}
    {(failure || job?.error) && <small role="alert">{failure || job?.error}</small>}
  </aside>
}
