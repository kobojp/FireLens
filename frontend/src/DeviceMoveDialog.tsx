import { useEffect, useRef, useState } from 'react'
import { confirmDialog, ModalBackdrop } from './AppDialog'
import { api, type DeviceMovePlan, type MoveDestination } from './api'
import type { ItemDetail, TreeNode } from './types'

const labels = { year: '年份', period: '月份／批次', building: '棟別' }
type Level = keyof typeof labels
const order = ['year', 'period', 'building'] as const
const month = (value: string) => Number(value.match(/^(0?[1-9]|1[0-2])月/)?.[1] ?? 13)
function children(parent?: TreeNode) {
  return (parent?.children ?? []).filter(n => !['(未分類)', '(未分棟)'].includes(n.key))
    .sort((a, b) => (a.type === 'period' ? month(a.key) - month(b.key) : 0) ||
      a.label.localeCompare(b.label, 'zh-TW', { numeric: true }))
}

export function DeviceMoveDialog({ item, nodes, disabled, onClose, onMoved, refresh }: {
  item: ItemDetail
  nodes: TreeNode[]
  disabled: boolean
  onClose: () => void
  onMoved: (destination: MoveDestination, warning?: string) => void
  refresh: () => Promise<void>
}) {
  const [destination, setDestination] = useState<MoveDestination>({
    year: item.year, period: item.period, building: item.building,
  })
  const { year, period, building } = destination
  const [plan, setPlan] = useState<DeviceMovePlan | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<Level | null>(null)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const sending = useRef(false)
  const years = children(nodes.find(n => n.key === item.category_code))
  const periods = children(years.find(n => n.key === year))
  const buildings = children(periods.find(n => n.key === period))
  const matches = buildings.filter(n => n.label.toLowerCase().includes(query.trim().toLowerCase()))
  const choices = { year: years, period: periods, building: matches }
  const crossYear = year !== item.year
  const crossBatch = crossYear || period !== item.period
  const same = !crossBatch && building === item.building
  const valid = !same && !adding && matches.some(n => n.key === building)
  const locked = disabled || saving

  useEffect(() => {
    if (!valid || !item.revision) return
    let active = true
    void api.moveItemFolder(item.id, item.revision, destination).then(result => {
      if (active) setPlan(result)
    }).catch(err => {
      if (active) setError(err instanceof Error ? err.message : '無法預覽移動')
    })
    return () => { active = false }
  }, [item.id, item.revision, destination, valid])

  function choose(level: Level, value: string) {
    setError('')
    setPlan(null)
    setQuery('')
    if (level === 'year') setDestination({ year: value, period: '', building: '' })
    if (level === 'period') {
      const next = children(periods.find(n => n.key === value))
      const keep = [building, item.building].find(key => next.some(n => n.key === key))
      setDestination({ year, period: value, building: keep ?? '' })
    }
    if (level === 'building') setDestination({ year, period, building: value })
  }

  async function create() {
    if (!adding || locked || sending.current || !name.trim()) return
    let value = name.trim()
    if (adding === 'year') {
      if (!/^\d{4}年?$/.test(value)) { setError('請輸入四位數年份，例如 2027年'); return }
      value = value.slice(0, 4) + '年'
    }
    if (adding === 'period' && /^(0?[1-9]|1[0-2])$/.test(value)) value = Number(value) + '月份更換'
    if (['(未分類)', '(未分棟)'].includes(value) || value.startsWith('.')) {
      setError('請使用實體資料夾名稱')
      return
    }
    const path = [item.category_name, ...order.slice(0, order.indexOf(adding)).map(k => destination[k]), value].join(' / ')
    sending.current = true
    setSaving(true)
    setError('')
    let created = false
    try {
      if (!await confirmDialog('確認建立「' + path + '」？取消移動仍會保留已建立的資料夾。')) return
      const base = { root_id: item.root_id, category_code: item.category_code }
      const result = adding === 'year' ? await api.createYearFolder({ ...base, year: value })
        : adding === 'period' ? await api.createPeriodFolder({ ...base, year, period: value })
        : await api.createBuildingFolder({ ...base, year, period, building: value })
      created = true
      await refresh()
      choose(adding, result[adding] ?? value)
      setAdding(null)
    } catch (err) {
      setError(created ? '資料夾已建立，請重新整理資料樹。' : err instanceof Error ? err.message : '無法建立資料夾')
    } finally {
      sending.current = false
      setSaving(false)
    }
  }

  function close() { if (!sending.current) onClose() }
  async function submit() {
    if (locked || sending.current || !valid || !item.revision || !plan?.revision) return
    sending.current = true
    setSaving(true)
    try {
      const result = await api.moveItemFolder(item.id, item.revision, destination, plan.revision)
      onMoved(destination, result.warning)
    } catch (err) {
      setPlan(null)
      setError(err instanceof Error ? err.message : '無法移動設備，請重新預覽')
      sending.current = false
      setSaving(false)
    }
  }

  return <ModalBackdrop className="preview-backdrop" onCancel={close}
    onMouseDown={event => { if (event.target === event.currentTarget) close() }}>
    <section className="prompt-dialog device-move" role="dialog" aria-modal="true" aria-label="移動設備">
      <div className="prompt-header">移動設備　{item.category_name} · {item.code}　{item.photo_count} 張照片</div>
      <div className="prompt-body">
        <div className="move-path">目前位置<strong>{item.relative_path}</strong></div>
        <div className="move-levels">
          {order.map(level => {
            const unavailable = level === 'period' ? !year : level === 'building' && !period
            return <div key={level} className={'move-' + level}>
              <label>{labels[level]}
                <select className="prompt-input" value={destination[level]} disabled={locked || unavailable || !!adding}
                  onChange={e => choose(level, e.target.value)}>
                  <option value="">請選擇{labels[level]}</option>
                  {choices[level].map(n => <option key={n.key} value={n.key}>{n.label}</option>)}
                </select>
              </label>
              <button type="button" className="secondary-button" disabled={locked || unavailable || !!adding}
                onClick={() => { setAdding(level); setName(''); setError(''); setPlan(null) }}>
                ＋新增{labels[level]}</button>
            </div>
          })}
        </div>
        {adding ? <div className="move-create">
          <label>新增{labels[adding]}
            <input className="prompt-input" value={name} disabled={saving}
              placeholder={{ year: '例如 2027年', period: '例如 1月份更換或特殊批次名稱', building: '例如 中正樓' }[adding]}
              onChange={e => setName(e.target.value)} />
          </label>
          <button type="button" disabled={saving} onClick={() => { setAdding(null); setError('') }}>取消新增</button>
          <button type="button" disabled={locked || !name.trim()} onClick={() => void create()}>建立資料夾</button>
        </div> : period && (buildings.length ? <label>搜尋棟別
          <input type="search" className="prompt-input" disabled={saving} value={query}
            placeholder="輸入關鍵字篩選棟別" onChange={e => {
              const text = e.target.value
              choose('building', '')
              setQuery(text)
            }} />
          {!matches.length && '找不到符合的棟別'}
        </label> : <div role="status">此月份尚未建立棟別，請按「＋新增棟別」。</div>)}
        {!item.revision ? <div role="alert">請重新選取設備後再試。</div>
          : error ? <div className="error-banner" role="alert">{error}</div>
          : !adding && same ? <div>目的地與目前位置相同，請選擇其他位置。</div>
          : valid && (plan ? <>
            <div className="move-path move-target">移動後位置<strong>{plan.target}</strong></div>
            {crossBatch && <div className="move-warning">即將{crossYear ? '跨年度' : '跨月份／批次'}移動設備。
              設備將從 {item.year} {item.period} 移至 {year} {period}，請確認新的更換批次。</div>}
            <div>保留設備編號、{plan.photos} 張照片{plan.files > plan.photos &&
              '、' + (plan.files - plan.photos) + ' 個其他檔案'}及設備異常紀錄。清冊內容維持不變。</div>
          </> : <div role="status">正在核對資料夾…</div>)}
      </div>
      <div className="prompt-footer">
        <button type="button" data-dialog-cancel disabled={saving} onClick={close}>取消</button>
        <button type="button" className="primary-button" disabled={locked || !valid || !plan?.revision}
          onClick={() => void submit()}>{saving && !adding ? '移動中…' : '確認移動'}</button>
      </div>
    </section>
  </ModalBackdrop>
}
