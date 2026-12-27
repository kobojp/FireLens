// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { api } from './api'
import { AppDialogHost } from './AppDialog'
import type { DuplicateJob, DuplicateReadiness, TreeNode } from './types'

const control = vi.hoisted(() => ({ automatic: false, connected: true, scan: 'idle', pending: 12, duplicate: 'idle', lastScan: null as string | null }))
vi.mock('./api', () => ({ api: {
  item: vi.fn(), moveItemFolder: vi.fn(), openItemFolder: vi.fn(),
  recentSlotTransfers: vi.fn(async () => []), itemIssue: vi.fn(async () => ({ label_id: null })),
  listRoots: vi.fn(async () => [{ id: 1, label: '甲照片' }, { id: 2, label: '乙照片' }]),
  issueLabels: vi.fn(async () => []), categories: vi.fn(async () => []), tree: vi.fn(async () => []),
  settings: vi.fn(async () => ({ auto_scan_on_start: control.automatic, auto_scan_min_interval_minutes: 5,
    quick_create: { category_code: 'extinguisher', year: '2026年', period: '', building: '' },
    new_item_panel_collapsed: true, slot_order: {}, theme: 'system' })),
  appInfo: vi.fn(async () => { throw new Error('no app info') }),
  rootStatus: vi.fn(async (id: number) => ({ root_id: id, connected: control.connected, pending_imports: 0, last_scan_at: control.lastScan })),
  offlineQueue: vi.fn(async () => []),
  scanStatus: vi.fn(async (id: number) => ({ root_id: id, state: control.scan, summary: control.scan === 'completed' ? {
    root_id: id, photos: 12, items: 4, categories: {}, added_items: 0, updated_items: 0, removed_items: 0,
    added_photos: 0, updated_photos: 0, removed_photos: 0,
  } : null })),
  startScan: vi.fn(async (id: number) => { control.scan = 'running'; return { root_id: id, state: 'running' } }),
  duplicateReadiness: vi.fn(async (id: number) => ({ root_id: id, total: 12, pending: control.pending,
    cloud_placeholder: 0, duplicate_scan_state: control.duplicate })),
  duplicateScan: vi.fn(), duplicateScanStatus: vi.fn(), duplicateCancel: vi.fn(),
} }))
vi.mock('./PhotoQualityView', () => ({ PhotoQualityView: () => <section>品質</section> }))
vi.mock('./DuplicatePhotoView', () => ({ DuplicatePhotoView: (props: {
  guidedRootId: number; guideTicket: number; guideHasPendingPaste: boolean; onGuideFinish: () => void; onGuideCancel: () => void
}) => <section aria-label="測試掃描工作頁" data-root={props.guidedRootId} data-ticket={props.guideTicket}
  data-paste={String(props.guideHasPendingPaste)}>
  <button onClick={props.onGuideFinish}>掃描完成返回</button><button onClick={props.onGuideCancel}>取消掃描引導</button>
</section> }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const dialog = () => document.querySelector('[role="dialog"]')
async function render() { await act(async () => root.render(<><App /><AppDialogHost /></>)) }
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(node => node.textContent?.includes(text))!
  expect(button).toBeTruthy(); await act(async () => button.click())
}
async function chooseRoot(id: number) {
  const select = container.querySelector('select')!
  await act(async () => { select.value = String(id); select.dispatchEvent(new Event('change', { bubbles: true })) })
}
async function advance() { await act(async () => vi.advanceTimersByTime(300)) }
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks()
  Object.assign(control, { automatic: false, connected: true, scan: 'idle', pending: 12, duplicate: 'idle', lastScan: null })
  container = document.createElement('div'); container.id = 'root'; document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); vi.clearAllTimers(); vi.useRealTimers(); document.body.replaceChildren()
})

function demoTree(): TreeNode[] {
  return [{ type: 'category', key: 'box', label: '放置盒', children: ['2026年', '2027年'].map(year => ({
    type: 'year', key: year, label: year, children: [
      { type: 'period', key: '1月', label: '1月', children: [
        { type: 'building', key: '中正樓', label: '中正樓', children: [
          { type: 'item', key: year + '1', label: year + '設備', id: Number.parseInt(year) },
        ] },
      ] },
    ],
  })) }]
}

it('opens the indexed device, previews a building and only moves on confirmation', async () => {
  control.pending = 0
  const nodes = demoTree()
  const buildings = nodes[0].children![0].children![0].children!
  const name = '新樓 / 燈區'
  const target: TreeNode = { type: 'building', label: name, key: name, children: [] }
  buildings.push(target)
  const item = { id: 2026, root_id: 1, category_id: 2, category_name: '放置盒', category_code: 'box',
    year: '2026年', period: '1月', building: '中正樓', code: '2026年設備', revision: 'before',
    relative_path: '放置盒/2026年/1月/中正樓/2026年設備', slots: ['前'], custom_slots: [],
    photos: [], filename_aliases: {}, photo_count: 0, status: 'empty' }
  const moved = { ...item, building: name, revision: 'after', relative_path: '放置盒/2026年/1月/新樓/燈區/2026年設備' }
  const other = nodes[0].children![1].children!
  for (const key of ['特殊批次', '10月份更換', '2月份更換']) other.push({ type: 'period', key, label: key, children: [] })
  const after = structuredClone(nodes)
  const dest = after[0].children![0].children![0].children!
  dest[1].children = dest[0].children
  dest[0].children = []
  vi.mocked(api.tree).mockResolvedValueOnce(nodes).mockResolvedValueOnce(after)
  vi.mocked(api.item).mockResolvedValueOnce(item).mockResolvedValueOnce(moved)
  vi.mocked(api.openItemFolder).mockResolvedValueOnce({ opened: true })
  const preview = { source: item.relative_path, target: moved.relative_path, photos: 0, files: 0, revision: 'token' }
  vi.mocked(api.moveItemFolder).mockResolvedValue(preview)
  await render()
  await click('全部展開')
  await click('2026年設備')
  await click('開啟資料夾')
  expect(api.openItemFolder).toHaveBeenCalledWith(2026, 'before')
  for (const action of ['取消', '確認移動']) {
    await click('移動設備')
    const [year, period, select] = dialog()!.querySelectorAll('select')
    expect(year.value).toBe('2026年')
    expect(period.value).toBe('1月')
    expect(select.value).toBe('中正樓')
    expect(dialog()!.querySelector<HTMLButtonElement>('.primary-button')?.disabled).toBe(true)
    expect(Array.from(select.options, option => option.value)).toEqual(['', '中正樓', name])
    await act(async () => { select.value = name; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(dialog()?.textContent).toContain(moved.relative_path)
    expect(api.moveItemFolder).toHaveBeenLastCalledWith(2026, 'before', { year: '2026年', period: '1月', building: name })
    await click(action)
    if (action === '取消') expect(api.moveItemFolder).toHaveBeenCalledOnce()
  }
  expect(api.moveItemFolder).toHaveBeenLastCalledWith(2026, 'before', { year: '2026年', period: '1月', building: name }, 'token')
  expect(container.querySelector('.folder-heading')?.textContent).toContain(name)
  expect(container.querySelector('.tree-item.selected')?.textContent).toContain(item.code)
  await click('移動設備')
  const [year, period, building] = dialog()!.querySelectorAll('select')
  const choose = async (field: HTMLSelectElement, value: string) => act(async () => {
    field.value = value
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await choose(year, '2027年')
  expect([period.value, building.value]).toEqual(['', ''])
  expect(Array.from(period.options, option => option.value)).toEqual(['', '1月', '2月份更換', '10月份更換', '特殊批次'])
  await choose(period, '1月')
  await choose(building, '中正樓')
  expect(dialog()?.textContent).toContain('跨年度')
  expect(api.moveItemFolder).toHaveBeenLastCalledWith(2026, 'after', {year: '2027年', period: '1月', building: '中正樓'})
  await choose(period, '特殊批次')
  expect(dialog()?.textContent).toContain('尚未建立棟別')
  expect(dialog()!.querySelector<HTMLButtonElement>('.primary-button')?.disabled).toBe(true)
  await click('取消')
})

it('expands and collapses just the current tree, including temporary search results', async () => {
  control.pending = 0
  vi.mocked(api.tree).mockResolvedValueOnce(demoTree()).mockResolvedValueOnce(demoTree()).mockResolvedValueOnce(demoTree())
  await render()
  const open = () => container.querySelectorAll('.tree-branch[open]').length
  expect(open()).toBe(1)
  await click('全部展開')
  expect(open()).toBe(7)
  const first = container.querySelector<HTMLElement>('.year > summary')!
  await act(async () => first.click())
  expect(open()).toBe(6)
  const search = container.querySelector<HTMLInputElement>('.tree-search')!
  async function filter(text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, text)
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await filter('2027年')
  expect(open()).toBe(4)
  await click('全部收合')
  expect(open()).toBe(0)
  await click('全部展開')
  expect(open()).toBe(4)
  await filter('')
  expect(open()).toBe(6)
  expect(first.parentElement?.hasAttribute('open')).toBe(false)
  await chooseRoot(2)
  expect(open()).toBe(1)
  await click('全部收合')
  expect(open()).toBe(0)
  await chooseRoot(1)
  expect(open()).toBe(6)
  expect(api.tree).toHaveBeenCalledTimes(3)
  expect(api.startScan).not.toHaveBeenCalled()
})

it('starts with information hidden and retains the toggle across tabs without fetching the tree', async () => {
  control.pending = 0
  await render()
  const handle = () => container.querySelector<HTMLButtonElement>('[aria-controls="browse-info"]')!
  const info = () => container.querySelector<HTMLElement>('#browse-info')!
  expect(handle().getAttribute('aria-expanded')).toBe('false')
  expect(info().hidden).toBe(true)
  const panel = container.querySelector('.photo-panel')!
  await act(async () => handle().click())
  expect(handle().getAttribute('aria-expanded')).toBe('true')
  expect(info().hidden).toBe(false)
  expect(container.querySelector('.photo-panel')).toBe(panel)
  await click('照片品質檢查')
  expect(handle()).toBeNull()
  await click('照片瀏覽')
  expect(info().hidden).toBe(false)
  await act(async () => handle().click())
  expect(info().hidden).toBe(true)
  expect(api.tree).toHaveBeenCalledOnce()
})

const card = () => container.querySelector('.floating-scan')
const job: DuplicateJob = { state: 'running', phase: 'indexing', full: false, total: 0, done: 0,
  analyzed: 0, cached: 0, pending: 0, skipped: 0, error: '', started_at: 1 }
async function tick(ms = 800) { await act(async () => vi.advanceTimersByTimeAsync(ms)) }

it('stays on browse and starts once on demand, shows actual progress then refreshes and fades', async () => {
  control.pending = 2
  vi.mocked(api.duplicateScan).mockResolvedValueOnce({ ...job, phase: 'queued' })
  vi.mocked(api.duplicateScanStatus).mockResolvedValueOnce(job)
    .mockResolvedValueOnce({ ...job, phase: 'hashing', total: 12, done: 6, analysis_started_at: Date.now() / 1000 - 3 })
    .mockResolvedValueOnce({ ...job, state: 'completed', total: 12, done: 12 })
  await render()
  expect(dialog()?.textContent).toContain('甲照片')
  expect(dialog()?.querySelector('select')?.value).toBe('incremental')
  expect(api.duplicateScan).not.toHaveBeenCalled()
  const button = dialog()!.querySelector<HTMLButtonElement>('.primary-button')!
  await act(async () => { button.click(); button.click() })
  expect(api.duplicateScan).toHaveBeenCalledOnce()
  expect(api.duplicateScan).toHaveBeenCalledWith(1, false)
  expect(dialog()).toBeNull()
  expect(container.querySelector('[aria-label="測試掃描工作頁"]')).toBeNull()
  expect(card()?.textContent).toContain('排隊中')
  expect(card()?.querySelector('progress')?.hasAttribute('value')).toBe(false)
  await tick()
  expect(card()?.textContent).toContain('正在讀取')
  expect(card()?.textContent).not.toContain('剩餘')
  await tick()
  expect(card()?.textContent).toContain('50%')
  expect(card()?.textContent).toContain('剩餘約')
  const calls = vi.mocked(api.tree).mock.calls.length
  await tick()
  expect(card()?.textContent).toContain('掃描完成')
  expect(api.tree).toHaveBeenCalledTimes(calls + 1)
  await tick(5000)
  expect(card()).toBeNull()
})

it('requires confirmation for a first full scan and keeps partial results visible', async () => {
  vi.mocked(api.duplicateScan).mockResolvedValueOnce({ ...job, state: 'completed', skipped: 1, pending: 2 })
  await render()
  expect(dialog()?.querySelector('select')?.value).toBe('full')
  await click('開始重複掃描')
  expect(api.duplicateScan).not.toHaveBeenCalled()
  await click('取消')
  expect(api.duplicateScan).not.toHaveBeenCalled()
  await click('開始重複掃描')
  await click('確認執行')
  expect(api.duplicateScan).toHaveBeenCalledWith(1, true)
  await tick(5100)
  expect(card()?.textContent).toContain('未檢查 1 張，待更新 2 張')
})

it('can override the suggested mode and shows start errors without navigation', async () => {
  vi.mocked(api.duplicateScan).mockRejectedValueOnce(new Error('照片品質掃描正在進行中'))
  await render()
  const select = dialog()!.querySelector('select')!
  await act(async () => { select.value = 'incremental'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await click('開始重複掃描')
  expect(api.duplicateScan).toHaveBeenCalledWith(1, false)
  expect(card()?.textContent).toContain('照片品質掃描正在進行中')
  expect(card()?.textContent).not.toContain('掃描完成')
  await act(async () => card()!.querySelector('button')!.click())
  expect(card()).toBeNull()
})

it('retries failed status reads and waits for actual cancellation', async () => {
  control.pending = 3
  vi.mocked(api.duplicateScan).mockResolvedValueOnce(job)
  vi.mocked(api.duplicateCancel).mockResolvedValueOnce({ ...job, cancel: true })
  vi.mocked(api.duplicateScanStatus).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ...job, state: 'cancelled' })
  await render(); await click('開始重複掃描'); await tick()
  expect(card()?.textContent).toContain('正在重試')
  await click('取消掃描')
  expect(api.duplicateCancel).toHaveBeenCalledWith(1)
  expect(card()?.textContent).not.toContain('已取消掃描')
  await tick(1600)
  expect(card()?.textContent).toContain('已取消掃描')
})

it('does not show or refresh a different root on a late result', async () => {
  control.pending = 4
  vi.mocked(api.duplicateScan).mockResolvedValueOnce(job)
  vi.mocked(api.duplicateScanStatus).mockResolvedValueOnce({ ...job, state: 'error', error: '來源無法讀取' })
  await render(); await click('開始重複掃描'); await chooseRoot(2)
  const calls = vi.mocked(api.tree).mock.calls.length
  await tick()
  expect(card()).toBeNull()
  expect(api.tree).toHaveBeenCalledTimes(calls)
  expect(dialog()?.textContent).toContain('乙照片')
  await click('稍後再說'); await chooseRoot(1)
  expect(card()?.textContent).toContain('來源無法讀取')
  expect(dialog()).toBeNull()
})

it('waits until the startup index scan completes', async () => {
  control.automatic = true
  await render()
  expect(api.startScan).toHaveBeenCalledOnce()
  expect(api.duplicateReadiness).not.toHaveBeenCalled()
  control.scan = 'completed'; await advance()
  expect(api.duplicateReadiness).toHaveBeenCalledWith(1)
  expect(dialog()?.textContent).toContain('先完成重複照片掃描')
})

it('checks cached completeness when the automatic scan interval has not elapsed', async () => {
  control.automatic = true; control.lastScan = new Date().toISOString()
  await render()
  expect(api.startScan).not.toHaveBeenCalled()
  expect(dialog()).not.toBeNull()
})

it('keeps a manual rescan from repeating an already dismissed reminder', async () => {
  await render(); await click('稍後再說'); await click('重新掃描')
  control.scan = 'completed'; await advance()
  expect(dialog()).toBeNull(); expect(api.duplicateReadiness).toHaveBeenCalledOnce()
})

it.each(['cancelled', 'error'])('does not prompt after index scan %s', async state => {
  control.automatic = true; await render(); control.scan = state; await advance()
  expect(api.duplicateReadiness).not.toHaveBeenCalled(); expect(dialog()).toBeNull()
})

it.each(['offline', 'complete', 'duplicate-running'])('does not prompt for %s', async state => {
  if (state === 'offline') control.connected = false
  if (state === 'complete') control.pending = 0
  if (state === 'duplicate-running') control.duplicate = 'running'
  await render(); expect(dialog()).toBeNull(); expect(api.duplicateScan).not.toHaveBeenCalled()
})

it('does not repeatedly prompt a dismissed root during the same session', async () => {
  await render(); await click('稍後再說'); await chooseRoot(2)
  expect(dialog()?.textContent).toContain('乙照片')
  await click('稍後再說'); await chooseRoot(1)
  expect(dialog()).toBeNull()
  expect(api.duplicateReadiness).toHaveBeenCalledTimes(2)
})

it('ignores a late response from the previous root', async () => {
  let finish!: (value: DuplicateReadiness) => void
  vi.mocked(api.duplicateReadiness).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await render(); await chooseRoot(2)
  await act(async () => finish({ root_id: 1, total: 90, pending: 90, cloud_placeholder: 0, duplicate_scan_state: 'idle' }))
  expect(dialog()?.textContent).toContain('乙照片')
  expect(dialog()?.textContent).not.toContain('90')
})

it('keeps a failed advisory request from blocking photo browsing', async () => {
  vi.mocked(api.duplicateReadiness).mockRejectedValueOnce(new Error('offline during check'))
  await render(); expect(dialog()).toBeNull()
  expect(container.querySelector('[aria-label="照片槽位牆"]')).not.toBeNull()
})

it('defers the advisory while the user is on another work page', async () => {
  let finish!: (value: DuplicateReadiness) => void
  vi.mocked(api.duplicateReadiness).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await render(); await click('照片品質檢查')
  await act(async () => finish({ root_id: 1, total: 12, pending: 12, cloud_placeholder: 0, duplicate_scan_state: 'idle' }))
  expect(dialog()).toBeNull()
  await click('照片瀏覽'); expect(dialog()).not.toBeNull()
})
