import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api'
import { confirmDialog, ModalBackdrop } from './AppDialog'
import { fromPaste, hasDesktopClipboardBridge, readDesktopClipboardImage } from './clipboardImage'
import { InspectorImageViewer } from './InspectorImageViewer'
import { displaySlotsForItem, photosInDisplayOrder } from './slots'
import type { DuplicateGroup, DuplicatePhotoRecord, ItemDetail, PhotoRecord } from './types'
import './duplicateCompare.css'

type Position = { group: DuplicateGroup; index: number; total: number; photoId: number }
type Target = { item: ItemDetail; slot: string; photo?: PhotoRecord }
type Props = {
  initial: Position & { rootId: number }
  category: string; query: string; review: string; scanning: boolean
  slotOrder?: Record<string, string[]>
  onChanged: (updated?: ItemDetail) => void
  onClose: () => void
}

function UploadPreview({ target, file, busy, error, matches, onCancel, onSave }: {
  target: Target; file: File; busy: boolean; error: string; matches: DuplicatePhotoRecord[] | null
  onCancel: () => void; onSave: () => void
}) {
  const [url, setUrl] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!busy) cancel.current?.focus()
  }, [matches, busy])
  useEffect(() => {
    const src = URL.createObjectURL(file)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  const [original, setOriginal] = useState<number | null>(null)
  return <ModalBackdrop className="preview-backdrop cmp-upload" onCancel={onCancel}>
    <section className="prompt-dialog" role="dialog" aria-modal="true" aria-label="確認照片">
      <header className="prompt-header">{matches ? '發現相同照片，尚未儲存' : target.photo ? '確認換圖' : '確認貼上照片'}</header>
      <div className="prompt-body">
        <strong>{target.item.relative_path} · {target.slot}</strong>
        {target.photo && <p>將取代 {target.photo.filename}，原照片會被覆蓋。</p>}
        <div className="cmp-previews">
          {target.photo && <figure><img alt="原照片" src={'/api/photos/' + target.photo.id + '/thumbnail?v=' + target.photo.mtime_ns} /><figcaption>原照片</figcaption></figure>}
          <figure>{url && <img alt="準備儲存的照片" src={url} />}<figcaption>{file.name}</figcaption></figure>
        </div>
        {matches && <p>以下來源已有相同內容，已允許共用的照片也會提醒。點選可查看原圖。</p>}
        {matches?.map(p => <button type="button" className="cmp-match" key={p.photo_id}
          onClick={() => setOriginal(p.photo_id)} disabled={busy}>{p.relative_path}</button>)}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer className="prompt-footer">
        <button type="button" ref={cancel} data-dialog-cancel disabled={busy} onClick={onCancel}>取消</button>
        <button type="button" className="danger-button" disabled={busy} onClick={onSave}>
          {busy ? '儲存中…' : matches ? '仍要儲存' : target.photo ? '確認換圖' : '確認儲存'}
        </button>
      </footer>
    </section>
    <InspectorImageViewer images={(matches ?? []).map(p => ({
      id: p.photo_id, filename: p.filename, title: p.code, subtitle: p.category, path: p.relative_path,
      src: '/api/photos/' + p.photo_id + '/content?v=' + p.mtime_ns,
    }))} activeId={original} onSelect={setOriginal} onClose={() => setOriginal(null)} />
  </ModalBackdrop>
}

export function DuplicateCompare({ initial, category, query, review, scanning, slotOrder, onChanged, onClose }: Props) {
  const { rootId } = initial
  const [position, setPosition] = useState<Position>(initial)
  const { group, index, total } = position
  const [rightId, setRightId] = useState<number | null>(null)
  const left = group.photos.find(p => p.photo_id === position.photoId) ?? group.photos[0]
  const others = group.photos.filter(p => p.item_id !== left.item_id)
  const right = others.find(p => p.photo_id === rightId) ?? others[0]
  const [items, setItems] = useState<ItemDetail[]>([])
  const [preview, setPreview] = useState<number | null>(null)
  const [pending, setPending] = useState<Target | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [matches, setMatches] = useState<DuplicatePhotoRecord[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [finished, setFinished] = useState(false)
  const [loading, setLoading] = useState(true)
  const locked = useRef(false)
  const alive = useRef(false)
  const pane = useRef<HTMLDivElement>(null)
  const selectedRight = right?.item_id
  const disabled = busy || loading || scanning
  const approved = right && group.allowed_pairs?.some(pair =>
    pair.includes(left.relative_path) && pair.includes(right.relative_path))

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    let current = true
    const ids = selectedRight ? [left.item_id, selectedRight] : [left.item_id]
    setLoading(true)
    setItems([])
    setError('')
    if (pane.current) pane.current.scrollTop = 0
    void Promise.all(ids.map(id => api.item(id))).then(data => {
      if (!current) return
      for (const [i, item] of data.entries()) {
        const same = group.photos.filter(p => p.item_id === ids[i])
        if (!item.revision || item.id !== ids[i] || item.root_id !== rootId ||
          !same.every(p => item.photos.some(photo => photo.id === p.photo_id &&
            photo.relative_path === p.relative_path && photo.mtime_ns === p.mtime_ns))) {
          throw new Error('設備或照片資料已變更，請關閉並重新掃描。')
        }
      }
      setItems(data)
    }).catch(err => { if (current) setError(String(err)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [group, left.item_id, selectedRight, rootId])

  function cancelUpload() {
    if (locked.current) return
    setPending(null)
    setFile(null)
    setMatches(null)
    setError('')
  }

  async function run(action: () => Promise<void>) {
    if (locked.current || !alive.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try { await action() }
    catch (err) { if (alive.current) setError(err instanceof Error ? err.message : String(err)) }
    finally { locked.current = false; setBusy(false) }
  }

  async function navigate(next: number, resume = false) {
    const params = new URLSearchParams({ category, query, review, offset: String(next), limit: '1' })
    if (resume) params.set('resume_sha', group.sha256)
    const data = await api.duplicateGallery(rootId, params)
    if (!alive.current) return
    const fresh = data.groups[0]
    if (!fresh) {
      setFinished(true)
      return
    }
    const same = group.sha256 === fresh.sha256
    const anchor = same && fresh.photos.find(p => p.relative_path === left.relative_path)
    setRightId(same ? fresh.photos.find(p => p.relative_path === right?.relative_path)?.photo_id ?? null : null)
    setPosition({ group: fresh, index: data.offset ?? next, total: data.total,
      photoId: (anchor || fresh.photos[0]).photo_id })
  }

  async function changed(message: string, updated?: ItemDetail) {
    if (!alive.current) return
    setFile(null)
    setPending(null)
    setMatches(null)
    setNotice(message)
    onChanged(updated)
    try { await navigate(index, true) }
    catch {
      setFinished(true)
      setError('操作已完成，但清單更新失敗。請關閉後重新整理。')
    }
  }

  function paste(target: Target) {
    if (disabled) return
    setError('')
    setPending(target)
    if (hasDesktopClipboardBridge()) void run(async () => {
      const image = await readDesktopClipboardImage()
      if (!image) throw new Error('剪貼簿中沒有支援的圖片，請複製後按 Ctrl+V。')
      setFile(image)
    })
  }

  async function save() {
    if (!pending || !file || disabled) return
    const { item, slot, photo } = pending
    await run(async () => {
      let updated
      try {
        updated = await api.importPhoto(item.id, slot, file, photo?.id, matches !== null, item.revision)
      } catch (err) {
        if (err instanceof ApiError && err.details?.code === 'duplicate_photo' && !matches) {
          setMatches(err.details.matches ?? [])
          return
        }
        if (err instanceof ApiError && err.details?.code === 'duplicate_index_required') {
          throw new Error('照片尚未儲存。請取消並關閉比對視窗，按「開始重複掃描」後再試。')
        }
        throw err
      }
      if (updated.offline_queued) {
        setPending(null)
        setFile(null)
        setMatches(null)
        setNotice('已加入離線佇列，尚未寫入來源。')
        return
      }
      await changed(photo ? '已換圖' : '已貼上照片', updated)
    })
  }

  async function remove(item: ItemDetail, photo: PhotoRecord) {
    if (disabled) return
    await run(async () => {
      if (!await confirmDialog('確定永久刪除這張照片？\n' + photo.relative_path + '\n刪除後無法復原。') || !alive.current) return
      const updated = await api.deletePhoto(photo.id, item.revision)
      await changed('已刪除 ' + photo.filename, updated)
    })
  }

  async function reviewPair() {
    if (!right || disabled || !items.length) return
    await run(async () => {
      const paths = [left.relative_path, right.relative_path]
      if (!await confirmDialog((approved ? '撤銷此共用例外？' : '允許這兩張共用？') + '\n' +
        paths.join('\n') + '\n貼上時仍會提醒。') || !alive.current) return
      await api.reviewDuplicate(rootId, group.sha256, paths, !approved)
      await changed(approved ? '已撤銷共用例外' : '已允許這兩張共用')
    })
  }

  const walls = items.map(item => {
    const slots = displaySlotsForItem(item, slotOrder?.[item.category_code])
    const photos = photosInDisplayOrder(item, slots)
    return { item, photos, slots: [...slots, ...(photos.some(p => !p.slot) ? [''] : [])] }
  })
  const images = walls.flatMap(({ item, photos }) => photos.map(p => ({
    id: p.id, filename: p.filename, title: item.code + ' · ' + p.filename,
    subtitle: item.relative_path, path: p.relative_path, src: '/api/photos/' + p.id + '/content?v=' + p.mtime_ns,
  })))

  function card(item: ItemDetail, slot: string, photo: PhotoRecord) {
    const duplicate = group.photos.some(p => p.photo_id === photo.id)
    const target = { item, slot, photo }
    return <div className={'cmp-photo' + (duplicate ? ' is-duplicate' : '')} key={photo.id}>
      <button type="button" className="cmp-image" onClick={() => setPreview(photo.id)} aria-label={'放大 ' + item.code + ' ' + photo.filename}>
        <img alt={photo.filename} loading="lazy" decoding="async" src={'/api/photos/' + photo.id + '/thumbnail?v=' + photo.mtime_ns} />
        {duplicate && <b>重複照片</b>}
      </button>
      <strong>{photo.filename}</strong>
      <div className="cmp-actions">
        {slot && <>
          <button type="button" disabled={disabled || !!photo.cloud_placeholder}
            onClick={e => e.currentTarget.parentElement?.querySelector('input')?.click()}>換圖</button>
          <input type="file" hidden accept=".jpg,.jpeg,.png,.heic,.heif" onChange={e => {
            const next = e.target.files?.[0]
            e.target.value = ''
            if (next && !disabled) { setError(''); setPending(target); setFile(next) }
          }} />
          <button type="button" disabled={disabled || !!photo.cloud_placeholder} onClick={() => paste(target)}>貼上取代</button>
        </>}
        <button type="button" className="cmp-delete" disabled={disabled || !!photo.cloud_placeholder}
          onClick={() => void remove(item, photo)}>刪除</button>
      </div>
    </div>
  }

  return <ModalBackdrop className="preview-backdrop cmp-backdrop" onCancel={() => { if (!locked.current) onClose() }}>
    <section className="cmp-window" role="dialog" aria-modal="true" aria-label="設備照片比對">
      <header className="cmp-bar">
        <strong>{finished ? '比對結果' : '重複群組 #' + (index + 1)}</strong>
        {!finished && <div className="cmp-actions">
          <button type="button" disabled={busy || !index} onClick={() => void run(() => navigate(index - 1))}>← 上一組</button>
          <span>{index + 1} / {total}</span>
          <button type="button" disabled={busy || index + 1 >= total} onClick={() => void run(() => navigate(index + 1))}>下一組 →</button>
        </div>}
        <button type="button" data-dialog-cancel disabled={busy} onClick={onClose}>關閉</button>
      </header>
      {notice && <div className="cmp-message" role="status">{notice}</div>}
      {error && !pending && <div className="cmp-message" role="alert">{error}</div>}
      {finished ? <div className="cmp-message">{!error && '目前篩選範圍內已無待確認的群組。'}</div> : <>
        {scanning && <div className="cmp-message">掃描中，暫停編輯照片。</div>}
        <div className="cmp-body" ref={pane}>
          {loading && <div role="status">載入設備照片中…</div>}
          {walls.map(({ item, photos, slots }, i) => {
            const choices = i ? others : group.photos.filter(p => p.item_id === left.item_id)
            return <section key={item.id} className="cmp-wall" aria-label={item.code}>
              <div className="cmp-heading">
                <div className="cmp-bar">
                  <strong>{item.category_name} · {item.code}</strong>
                  <button type="button" disabled={busy} onClick={() => void run(async () => {
                    await api.openItemFolder(item.id, item.revision!)
                  })}>開啟資料夾</button>
                </div>
                <small>{item.relative_path}</small>
                {choices.length > 1 && <label>{i ? '右側比對' : '左側照片'}
                  <select disabled={busy} value={(i ? right : left).photo_id} onChange={event => {
                    const id = Number(event.target.value)
                    if (i) setRightId(id)
                    else setPosition({ ...position, photoId: id })
                  }}>
                    {choices.map(p => <option key={p.photo_id} value={p.photo_id}>{p.relative_path}</option>)}
                  </select>
                </label>}
              </div>
              <div className="cmp-slots">
                {slots.map(slot => {
                  const members = photos.filter(p => (p.slot ?? '') === slot)
                  return <section key={slot} className="cmp-slot">
                    <div className="cmp-bar"><strong>{slot || '未對應照片'}</strong>
                      {slot && <button type="button" disabled={disabled} onClick={() => paste({ item, slot })}>＋ 貼上</button>}
                    </div>
                    {members.length ? members.map(p => card(item, slot, p)) : <div className="cmp-empty">尚無照片</div>}
                  </section>
                })}
              </div>
            </section>
          })}
        </div>
        <footer className="cmp-bar">
          {right ? <>
            <div><strong>{left.code}／{left.filename} ↔ {right.code}／{right.filename}</strong>
              <small>{approved ? '已允許共用' : '內容相同'} · 本組還有 {group.remaining_pairs ?? 0} 對待確認</small></div>
            <button type="button" className="cmp-primary" disabled={disabled || items.length !== 2}
              onClick={() => void reviewPair()}>{approved ? '撤銷例外' : '允許這兩張共用'}</button>
          </> : <strong>同資料夾內的重複照片不能設為例外，請核對槽位與檔名。</strong>}
        </footer>
      </>}
    </section>
    <InspectorImageViewer images={images} activeId={preview} onSelect={setPreview} onClose={() => setPreview(null)} />
    {pending && !file && <ModalBackdrop className="preview-backdrop cmp-upload" onCancel={cancelUpload}
      onPaste={event => {
        event.preventDefault()
        if (locked.current) return
        const image = fromPaste(event.clipboardData.items)
        if (image) { setError(''); setFile(image) }
        else setError('請先複製支援的圖片。')
      }}>
      <section className="prompt-dialog" role="dialog" aria-modal="true" aria-label="貼上照片">
        <header className="prompt-header">{pending.item.code} · {pending.slot}</header>
        <div className="prompt-body">{busy ? '讀取剪貼簿…' : '請按 Ctrl+V 貼上圖片，確認後才會儲存。'}
          {error && <p role="alert">{error}</p>}</div>
        <footer className="prompt-footer"><button type="button" disabled={busy} onClick={cancelUpload}>取消</button></footer>
      </section>
    </ModalBackdrop>}
    {pending && file && <UploadPreview target={pending} file={file} error={error} busy={busy}
      matches={matches} onCancel={cancelUpload} onSave={() => void save()} />}
  </ModalBackdrop>
}
