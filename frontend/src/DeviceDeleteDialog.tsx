import { useEffect, useRef, useState } from 'react'
import { ModalBackdrop } from './AppDialog'
import { api, type DeleteConfirmation } from './api'
import type { ItemDetail } from './types'

export function DeviceDeleteDialog({ item, busy, scanning, onClose, onConfirm }: {
  item: ItemDetail
  busy: boolean
  scanning: boolean
  onClose: () => void
  onConfirm: (confirmation: DeleteConfirmation) => Promise<void>
}) {
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.previewDeleteItem>> | null>(null)
  const [name, setName] = useState('')
  const [include, setInclude] = useState(false)
  const [error, setError] = useState('')
  const sending = useRef(false)

  useEffect(() => {
    let active = true
    if (!item.revision) {
      setError('無法確認設備版本，請重新選取設備。')
      return
    }
    void api.previewDeleteItem(item.id, item.revision).then(result => {
      if (active) setPreview(result)
    }).catch(err => {
      if (active) setError(err instanceof Error ? err.message : '無法讀取資料夾內容')
    })
    return () => { active = false }
  }, [item.id, item.revision])

  const extras = preview?.system_files ?? []
  const count = item.photos.length + extras.length
  const allowed = !!preview?.revision && !busy && !scanning && name === item.code && (!count || include)
  function close() { if (!busy && !sending.current) onClose() }
  async function submit() {
    if (!allowed || !preview || sending.current) return
    sending.current = true
    try {
      await onConfirm({ name, preview_revision: preview.revision, delete_contents: include })
    } catch (err) {
      setPreview(null)
      setError(err instanceof Error ? err.message : '刪除失敗，請確認資料夾內容')
    } finally { sending.current = false }
  }
  return <ModalBackdrop className="preview-backdrop" onCancel={close}
    onMouseDown={event => { if (event.target === event.currentTarget) close() }}>
    <section className="prompt-dialog device-delete" role="dialog" aria-modal="true" aria-label="確認刪除">
      <div className="prompt-header">刪除設備資料夾</div>
      <div className="prompt-body">
        <b>{item.relative_path}</b>
        {error ? <p role="alert" className="error-banner">{error}</p>
          : !preview ? <p role="status">正在核對資料夾內容…</p>
          : <>
            {count > 0 ? <>
              <p>{item.photos.length} 張照片{extras.length > 0 && <>、{extras.length} 個 Windows 設定檔</>}</p>
              <ul>
                {item.photos.map(photo => <li key={photo.filename}>{photo.filename}</li>)}
                {extras.map(file => <li key={file}>{file}（檔案總管可能隱藏此檔案）</li>)}
              </ul>
              <label className="device-delete-check">
                <input type="checkbox" checked={include} disabled={busy}
                  onChange={event => setInclude(event.target.checked)} />
                <span>連同上列 {count} 個檔案一併永久刪除，無法復原</span>
              </label>
            </> : <p>資料夾是空的，將只刪除此設備資料夾。</p>}
            <label>請輸入設備名稱 <strong>{item.code}</strong> 確認刪除
              <input className="prompt-input" value={name} placeholder={item.code} disabled={busy}
                onChange={event => setName(event.target.value)} />
            </label>
            {scanning && <p role="status">掃描中，請稍後再操作。</p>}
          </>}
      </div>
      <div className="prompt-footer">
        <button type="button" data-dialog-cancel disabled={busy} onClick={close}>{error ? '關閉' : '取消'}</button>
        {!error && <button type="button" className="danger" disabled={!allowed} onClick={() => void submit()}>
          {busy ? '刪除中…' : '永久刪除'}
        </button>}
      </div>
    </section>
  </ModalBackdrop>
}
