// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import App from './App'
import { FolderIssue, folderIssue } from './FolderIssue'
import { PairReview } from './DuplicatePhotoPanel'
import { displaySlotsForItem } from './slots'
import type { ItemDetail, DuplicatePhotoRecord } from './types'
import { api, ApiError } from './api'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren() })

async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(node => node.textContent?.includes(text))!
  expect(button, text).toBeTruthy()
  await act(async () => button.click())
}

it.each([false, true])('opens the matching photo from browse, returns with the same unsaved file and cancels safely (stale=%s)', async stale => {
  const container = document.createElement('div')
  container.id = 'root'
  document.body.append(container)
  const root = createRoot(container)
  const stub = (name: keyof typeof api, data: unknown) => vi.spyOn(api as unknown as Record<string, () => Promise<unknown>>, name).mockResolvedValue(data)
  stub('listRoots', [{ id: 1, label: '測試' }])
  stub('categories', [])
  stub('issueLabels', [])
  stub('settings', { auto_scan_on_start: false, slot_order: {}, new_item_panel_collapsed: true,
    quick_create: { category_code: 'extinguisher', year: '', period: '', building: '' } })
  stub('rootStatus', { connected: true })
  stub('offlineQueue', [])
  stub('scanStatus', { state: 'idle' })
  stub('duplicateReadiness', { pending: 0 })
  stub('appInfo', { version: 'test' })
  stub('itemIssue', { label_id: null })
  stub('tree', [1, 2].map(id => ({ type: 'item', key: String(id), id, label: '設備' + id })))
  const match = { photo_id: 5, item_id: 2, filename: '完成.jpg', slot: '完成', relative_path: '設備2/完成.jpg',
    code: '設備2', category: '滅火器', category_code: 'extinguisher', year: '115', period: '11', building: '中', mtime_ns: 2 }
  vi.spyOn(api, 'item').mockImplementation(async id => ({
    id, root_id: 1, code: '設備' + id, relative_path: '設備' + id, slots: ['完成'], custom_slots: [],
    category_code: 'extinguisher', photos: id === 1 ? [] : [{ ...match, id: 5 }],
  } as unknown as Awaited<ReturnType<typeof api.item>>))
  const upload = vi.spyOn(api, 'importPhoto').mockRejectedValue(new ApiError(409, '重複', {
    code: 'duplicate_photo', message: '重複', matches: [match, { ...match, photo_id: 6, filename: '前.jpg' }],
  }))
  Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL: vi.fn() })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  try {
    await act(async () => root.render(<App />))
    await click('設備1')
    const input = container.querySelector<HTMLInputElement>('.add-photo-button input')!
    Object.defineProperty(input, 'files', { value: [new File(['x'], '貼圖.jpg')] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(document.querySelectorAll('.duplicate-match-list li')).toHaveLength(2)
    if (stale) {
      vi.mocked(api.item).mockResolvedValueOnce({ root_id: 1, id: 2, photos: [] } as unknown as ItemDetail)
      await click('查看原照片')
      expect(document.querySelector('.duplicate-match-list')).toBeTruthy()
      expect(document.querySelector('[role=alert]')?.textContent).toContain('已變更')
    }
    await click('查看原照片')
    expect(api.item).toHaveBeenLastCalledWith(2)
    expect(container.querySelector('[data-photo-id="5"]')).toBeTruthy()
    await click('返回原設備')
    expect(api.item).toHaveBeenLastCalledWith(1)
    expect(document.querySelector('.duplicate-match-list')).toBeTruthy()
    await click('取消')
    expect(upload).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
  }
})

it('previews one folder note, supports clear, and ignores the default three-slot order', async () => {
  const category = { code: 'extinguisher', name: '滅火器', slots: ['編號', '藥劑', '完成'], filename_aliases: {},
    slot_rules: ['失壓', '錶壞', '瓶身超過十年'].map(label => ({ label, enabled: true, slots: ['前', '中', '完成'] })) }
  const { slots, choices } = folderIssue('中-01-02（瓶身超過10年）', category,
    [{ name: '瓶身超過10年', id: 1, active: 1, sort_order: 0 }])
  expect(choices).toEqual(['失壓', '錶壞', '瓶身超過十年'])
  expect(displaySlotsForItem({ slots, conditional_slots: true } as ItemDetail, category.slots)).toEqual(['前', '中', '完成'])
  expect(folderIssue('中-01-02(其他)', category, []).slots).toEqual(category.slots)
  const el = document.createElement('div')
  const root = createRoot(el)
  const change = vi.fn()
  await act(async () => root.render(<FolderIssue name="中-01-02(失壓)" labels={[]} category={category}
    busy={false} sync setSync={vi.fn()} change={change} />))
  const select = el.querySelector('select')!
  expect(select.value).toBe('失壓')
  for (const value of ['錶壞', '']) {
    await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(change).toHaveBeenLastCalledWith(value ? '中-01-02(錶壞)' : '中-01-02')
  }
  await act(async () => root.unmount())
})

function devicePhoto(id: number, category: string, code: string, slot: string | null = '藥劑'): DuplicatePhotoRecord {
  const filename = (slot ?? '其他') + '.jpg'
  return { photo_id: id, item_id: id, category, category_code: category, code, slot, filename,
    year: '2026年', period: id + '月', building: '大樓', relative_path: id + '/' + code + '/' + filename, mtime_ns: 123 }
}

async function warning(photos: DuplicatePhotoRecord[], allowed_pairs: [string, string][] = []) {
  const el = document.createElement('div')
  const root = createRoot(el)
  const group = { count: photos.length, device_count: new Set(photos.map(p => p.item_id)).size,
    sha256: 'abc', photos, allowed_pairs }
  await act(async () => root.render(<PairReview group={group} busy={false} onReview={vi.fn()} />))
  const text = el.querySelector('.device-photo-warning')?.textContent
  if (text) expect(el.textContent).not.toContain('不同資料夾照片相同')
  if (group.device_count < group.count) expect(el.textContent).toContain('同資料夾內照片相同')
  await act(async () => root.unmount())
  return text
}

it.each(['滅火器', '燈具', '水帶', '自訂設備'])('identifies different %s codes sharing an exact photo', async category => {
  const slot = category === '滅火器' ? '藥劑' : '前'
  const text = await warning([devicePhoto(1, category, '中-13-19', slot), devicePhoto(2, category, '中-13-17', slot)])
  expect(text).toContain('不同設備使用同一張照片')
  expect(text).toContain(category + ' 中-13-19、中-13-17 的「' + slot + '」照片相同')
})

it('keeps same-folder and same-number history separate from different-device warnings', async () => {
  const a = devicePhoto(1, '滅火器', '中-13-A')
  const b = devicePhoto(2, '滅火器', '中-13-A')
  expect(await warning([a, { ...b, item_id: 1, slot: '完成' }])).toBeUndefined()
  expect(await warning([a, b, devicePhoto(3, '滅火器', '中-13-a（失壓）')])).toBeUndefined()
  const text = await warning([a, devicePhoto(3, '水帶', a.code, null)])
  expect(text).toContain('滅火器 中-13-A「藥劑」')
  expect(text).toContain('水帶 中-13-A「其他.jpg」')
})

it('only warns about outstanding cross-device paths even in mixed groups', async () => {
  const a = devicePhoto(1, '燈具', 'A', '前')
  const b = devicePhoto(2, '燈具', 'B', '中')
  const c = { ...a, photo_id: 3, relative_path: '1/A/後.jpg', slot: '後' }
  const pair: [string, string] = [b.relative_path, a.relative_path]
  const mixed = await warning([a, b, c], [pair])
  expect(mixed).not.toContain('「前」')
  expect(mixed).toContain('「後」')
  expect(await warning([a, b, c], [pair, [c.relative_path, b.relative_path]])).toBeUndefined()
  expect(await warning([a, b], [pair])).toBeUndefined()
  expect(await warning([a, b])).toContain('「前」')
})

it('restricts pair selection to a different folder, displays outstanding pairs, and revokes by exact path', async () => {
  const photos = ['A/前.jpg', 'A/中.jpg', 'B/完成.jpg'].map((relative_path, i) =>
    ({ photo_id: i, item_id: i === 2 ? 2 : 1, relative_path } as DuplicatePhotoRecord))
  const group = { count: 3, device_count: 2, photos, sha256: 'abc', remaining_pairs: 2 }
  const el = document.createElement('div')
  const root = createRoot(el)
  const review = vi.fn()
  const view = (pairs: [string, string][]) => <PairReview group={{ ...group, allowed_pairs: pairs }} busy={false} onReview={review} />
  await act(async () => root.render(view([])))
  const [a, b] = el.querySelectorAll('select')
  await act(async () => { a.value = 'A/前.jpg'; a.dispatchEvent(new Event('change', { bubbles: true })) })
  expect([...b.options].map(o => o.value)).toEqual(['', 'B/完成.jpg'])
  await act(async () => { b.value = 'B/完成.jpg'; b.dispatchEvent(new Event('change', { bubbles: true })) })
  el.querySelector('button')!.click()
  const pair: [string, string] = ['A/前.jpg', 'B/完成.jpg']
  expect(review).toHaveBeenCalledWith(pair, true)
  await act(async () => root.render(view([pair])))
  expect(el.textContent).toContain('2 組配對待確認')
  el.querySelector<HTMLButtonElement>('.pair-approved button')!.click()
  expect(review).toHaveBeenLastCalledWith(pair, false)
  await act(async () => root.unmount())
})
