// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TreeView } from './TreeView'
import { branchPathKey, updateBranchPaths } from './tree'
import { DeviceDeleteDialog } from './DeviceDeleteDialog'
import { api } from './api'
import type { ItemDetail, TreeNode } from './types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const path: TreeNode[] = [
  { type: 'category', key: 'extinguisher', label: '滅火器' },
  { type: 'year', key: '2027年', label: '2027年' },
  { type: 'period', key: '1月', label: '1月' },
  { type: 'building', key: '中正樓', label: '中正樓' },
  { type: 'item', key: '7', label: '中-06-61', id: 7, photo_count: 3 },
]
for (let i = 1; i < path.length; i++) path[i - 1].children = [path[i]]

it('sends the full path from each action without toggling or selecting a device', async () => {
  const container = document.createElement('div')
  const app = createRoot(container)
  const select = vi.fn(), toggle = vi.fn(), change = vi.fn(), add = vi.fn()
  const render = (disabled: boolean) => act(async () => app.render(<TreeView
    nodes={[path[0]]} selectedId={null} onSelectItem={select} onCreate={add}
    onToggle={toggle} onFolderAction={change} actionsDisabled={disabled} />))
  await render(false)
  const actions = container.querySelectorAll<HTMLButtonElement>('.tree-tools button')
  expect(actions).toHaveLength(10)
  for (const [index, button] of Array.from(actions).entries()) {
    button.click()
    const branch = path.slice(0, Math.min(path.length, 2 + Math.floor(index / 2)))
    expect(button.getAttribute('aria-label')).toContain(branch.at(-1)?.label)
    expect(change).toHaveBeenLastCalledWith(branch, index >= 6 ? ['rename', 'move', 'open', 'delete'][index - 6] : index % 2 ? 'delete' : 'rename')
  }
  expect(select).not.toHaveBeenCalled()
  expect(add).not.toHaveBeenCalled()
  expect(toggle).not.toHaveBeenCalled()
  expect(container.querySelector('button button')).toBeNull()
  expect(container.querySelector('.tree-item-row small')?.textContent).toBe('3')
  await render(true)
  expect(container.querySelectorAll('.tree-tools button:disabled')).toHaveLength(10)
  await act(async () => app.unmount())
})

it('remaps only the changed subtree and leaves similarly named siblings expanded', () => {
  const before = branchPathKey(path.slice(0, 3))
  const paths = [before, before + '/building:A', before + '2', 'unrelated']
  expect(updateBranchPaths(paths, before, 'new')).toEqual(['new', 'new/building:A', before + '2', 'unrelated'])
  expect(updateBranchPaths(paths, before, null)).toEqual([before + '2', 'unrelated'])
})

const equipment: ItemDetail = {
  id: 7, root_id: 1, code: '測試1', revision: 'original', relative_path: '水帶/2026年/11月更換/中正樓/測試1',
  category_id: 4, category_code: 'folder_hose', category_name: '水帶', building: '中正樓',
  year: '2026年', period: '11月更換', status: 'empty', photo_count: 0, photos: [],
  filename_aliases: {}, slots: ['前', '中', '後'], custom_slots: [],
}
async function typeName(name: string) {
  const field = document.querySelector<HTMLInputElement>('.device-delete .prompt-input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, name)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it.each(['photo', 'ini', 'both', 'empty'])('requires explicit opt-in only for nonempty devices (%s)', async kind => {
  const app = createRoot(document.createElement('div'))
  const files = kind === 'ini' || kind === 'both' ? ['desktop.ini'] : []
  const photos = kind === 'photo' || kind === 'both' ? [{ filename: '前.jpg' }] : []
  const preview = vi.spyOn(api, 'previewDeleteItem').mockResolvedValue({ revision: 'disk', system_files: files })
  const confirm = vi.fn(async () => {})
  const render = () => act(async () => app.render(<DeviceDeleteDialog item={{ ...equipment, photos } as ItemDetail}
    busy={false} scanning={false} onClose={vi.fn()} onConfirm={confirm} />))
  try {
    await render()
    expect(preview).toHaveBeenCalledWith(7, 'original')
    const submit = document.querySelector<HTMLButtonElement>('.device-delete button.danger')!
    const checkbox = document.querySelector<HTMLInputElement>('.device-delete input[type=checkbox]')
    expect(submit.disabled).toBe(true)
    await typeName('測試1')
    if (kind === 'empty') {
      expect(checkbox).toBeNull()
    } else {
      expect(submit.disabled).toBe(true)
      expect(checkbox?.checked).toBe(false)
      if (files.length) expect(document.body.textContent).toContain('desktop.ini')
      if (photos.length) expect(document.body.textContent).toContain('前.jpg')
      await act(async () => checkbox!.click())
      await typeName('測試2')
      expect(submit.disabled).toBe(true)
      await typeName('測試1')
    }
    expect(submit.disabled).toBe(false)
    await act(async () => { submit.click(); submit.click() })
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ name: '測試1', preview_revision: 'disk', delete_contents: kind !== 'empty' })
    await act(async () => app.render(null))
    await render()
    expect(document.querySelector<HTMLInputElement>('.device-delete .prompt-input')?.value).toBe('')
    expect(document.querySelector<HTMLInputElement>('.device-delete input[type=checkbox]')?.checked).toBeFalsy()
  } finally { await act(async () => app.unmount()); preview.mockRestore() }
})

it('shows the blocking filename without a delete action if preview fails', async () => {
  const app = createRoot(document.createElement('div'))
  const preview = vi.spyOn(api, 'previewDeleteItem').mockRejectedValue(new Error('未列出的檔案「文件.txt」'))
  try {
    await act(async () => app.render(<DeviceDeleteDialog item={equipment}
      busy={false} scanning={false} onClose={vi.fn()} onConfirm={vi.fn()} />))
    expect(document.querySelector('.device-delete [role=alert]')?.textContent).toContain('文件.txt')
    expect(document.querySelector('.device-delete .danger, .device-delete input')).toBeNull()
  } finally { await act(async () => app.unmount()); preview.mockRestore() }
})
