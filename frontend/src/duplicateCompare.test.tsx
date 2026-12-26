// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { api, ApiError } from './api'
import { AppDialogHost } from './AppDialog'
import { DuplicatePhotoPanel } from './DuplicatePhotoPanel'
import type { DuplicateGallery, DuplicateGroup, ItemDetail } from './types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root
const jump = vi.fn()
const updated = vi.fn()
const item = (id: number) => ({
  id, root_id: 1, code: 'EQ' + id, relative_path: '水帶/EQ' + id, revision: 'rev' + id,
  category_name: '水帶', slots: ['前','中','後'], custom_slots: ['補充'],
  photos: ['前','中',null].map((slot, i) => ({
    id: id*10+i, slot, relative_path: '水帶/EQ'+id+'/'+i+'.jpg', filename: i+'.jpg', mtime_ns: 1,
  })),
} as ItemDetail)
function group(ids: number[], sha256 = 'test'): DuplicateGroup {
  return { sha256, device_count: new Set(ids).size, count: ids.length, remaining_pairs: 1,
    photos: ids.map((id,i) => {
      const device = item(id)
      const photo = device.photos[ids.indexOf(id) === i ? 0 : 1]
      return { ...photo, item_id:id, photo_id:photo.id, code:device.code, category:'水帶',
        year:'2026',period:'12',building:'B',category_code:'hose' }
    }) }
}
function gallery(groups: DuplicateGroup[], offset=0): DuplicateGallery {
  return { groups, total: 21, offset, total_photos:42, total_devices:3, pending:0, skipped:0 }
}
function button(label: string, within: ParentNode = document) {
  const result = [...within.querySelectorAll('button')].find(b=>b.textContent?.includes(label)
    && !b.closest<HTMLElement>('.preview-backdrop')?.inert && !b.closest<HTMLElement>('#root')?.inert)
  if (!result) throw Error('Missing '+label)
  return result
}
async function click(label: string, within?: ParentNode) {
  await act(async () => button(label,within).click())
}
const modal = () => document.querySelector<HTMLElement>('.cmp-window')!
async function esc() {
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape', bubbles:true})) })
}
function panel(id=1) {
  return <><DuplicatePhotoPanel rootId={id} roots={[]} onOpenItem={jump} onItemChanged={updated}/><AppDialogHost /></>
}
async function open(g=group([1,2])) {
  const load=vi.spyOn(api,'duplicateGallery').mockResolvedValue(gallery([g]))
  await act(async () => root.render(panel()))
  button('查看設備照片').focus()
  await click('查看設備照片')
  return load
}
beforeEach(() => {
  const host=document.createElement('div')
  host.id='root'
  document.body.append(host)
  root=createRoot(host)
  vi.spyOn(api,'categories').mockResolvedValue([])
  vi.spyOn(api,'duplicateScanStatus').mockResolvedValue({state:'idle'} as never)
  vi.spyOn(api,'item').mockImplementation(async id=>item(id))
  vi.stubGlobal('URL', {createObjectURL:()=> 'blob:preview',revokeObjectURL:vi.fn()})
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('opens a single wall, keeps extras, nested preview, focus and original page', async () => {
  await open(group([1,1]))
  expect(jump).not.toHaveBeenCalled()
  expect(modal().querySelectorAll('.cmp-wall')).toHaveLength(1)
  expect(modal().querySelectorAll('.is-duplicate')).toHaveLength(2)
  expect(modal().textContent).toContain('未對應照片')
  expect(modal().textContent).toContain('補充')
  expect(modal().textContent).not.toContain('允許這兩張')
  await act(async()=>modal().querySelector<HTMLButtonElement>('.cmp-image')!.click())
  expect(document.querySelector('.inspector-lightbox')).toBeTruthy()
  await esc()
  expect(document.querySelector('.inspector-lightbox')).toBeNull()
  expect(modal()).toBeTruthy()
  await esc()
  expect(modal()).toBeNull()
  expect(document.activeElement).toBe(button('查看設備照片'))
})

it('moves across pages without moving the list, rejects late equipment responses', async () => {
  const load=vi.spyOn(api,'duplicateGallery').mockResolvedValueOnce(gallery(Array.from({length:20},(_,i)=>group([1,2],String(i)))))
    .mockResolvedValueOnce(gallery([group([2,3])],20))
  await act(async()=>root.render(panel()))
  const buttons=[...document.querySelectorAll('button')].filter(b=>b.textContent==='查看設備照片')
  await act(async()=>buttons[38].click())
  expect(modal().textContent).toContain('#20')
  let resolve!: (value: ItemDetail)=>void
  vi.mocked(api.item).mockReturnValueOnce(new Promise(done=>{resolve=done}))
  await click('下一組')
  expect(load.mock.calls[1][1].get('offset')).toBe('20')
  expect(button('下一組').disabled).toBe(true)
  await act(async()=>root.render(panel(2)))
  await act(async()=>resolve(item(2)))
  expect(modal()).toBeNull()
  expect(jump).not.toHaveBeenCalled()
})

it('reviews only the selected cross-folder pair and continues after success', async () => {
  const review=vi.spyOn(api,'reviewDuplicate').mockResolvedValue({allowed:true})
  const load=await open(group([1,2,3]))
  const select=modal().querySelector('select')!
  await act(async()=>{select.value='30'; select.dispatchEvent(new Event('change',{bubbles:true}))})
  expect(modal().querySelectorAll('.cmp-wall')[1].textContent).toContain('EQ3')
  await click('允許這兩張',modal())
  await click('取消')
  expect(review).not.toHaveBeenCalled()
  load.mockResolvedValue(gallery([group([2,3],'next')],1))
  await click('允許這兩張',modal())
  await click('確認執行')
  expect(review).toHaveBeenCalledWith(1,'test',['水帶/EQ1/0.jpg','水帶/EQ3/0.jpg'],true)
  expect(load.mock.calls.at(-1)?.[1].get('resume_sha')).toBe('test')
  expect(modal().textContent).toContain('#2')
})

it('requires explicit deletion and prevents editing a stale source',async()=>{
  const del=vi.spyOn(api,'deletePhoto').mockRejectedValue(new Error('設備已變更'))
  await open()
  await click('刪除',modal())
  await esc()
  expect(del).not.toHaveBeenCalled()
  await click('刪除',modal())
  await click('確認執行')
  expect(del).toHaveBeenCalledWith(10,'rev1')
  expect(modal().textContent).toContain('設備已變更')
  expect(updated).not.toHaveBeenCalled()
})

it('previews replacements, handles duplicate approval and never writes on paste cancellation', async () => {
  const upload=vi.spyOn(api,'importPhoto').mockRejectedValueOnce(new ApiError(409,'duplicate',
    {code:'duplicate_photo', message:'duplicate',matches:group([1,2]).photos}))
    .mockResolvedValue(item(1))
  const load=await open()
  const file=new File(['data'],'new.jpg',{type:'image/jpeg'})
  await click('＋ 貼上',modal())
  const paste=new Event('paste',{bubbles:true})
  Object.defineProperty(paste,'clipboardData',{value:{items:[{kind:'file',type:file.type,getAsFile:()=>file}]}})
  await act(async()=>{document.activeElement!.dispatchEvent(paste)})
  expect(document.querySelector('.cmp-upload img')).toBeTruthy()
  await esc()
  expect(upload).not.toHaveBeenCalled()
  const input=modal().querySelector('input')!
  Object.defineProperty(input,'files',{value:[file]})
  await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}))})
  expect(upload).not.toHaveBeenCalled()
  await click('確認換圖',document.querySelector('.cmp-upload')!)
  expect(upload).toHaveBeenCalledWith(1,'前',file,10,false,'rev1')
  expect(document.querySelectorAll('.cmp-match')).toHaveLength(2)
  expect(document.activeElement?.textContent).toBe('取消')
  load.mockResolvedValue(gallery([]))
  await click('仍要儲存')
  expect(upload).toHaveBeenLastCalledWith(1,'前',file,10,true,'rev1')
  expect(updated).toHaveBeenCalledWith(item(1))
  expect(modal().textContent).toContain('已無待確認')
})

it('can revoke just the displayed pair',async()=>{
  const review=vi.spyOn(api,'reviewDuplicate').mockResolvedValue({allowed:false})
  const data=group([1,2])
  const pair: [string,string]=[data.photos[0].relative_path,data.photos[1].relative_path]
  const load=await open({...data,allowed_pairs:[pair],remaining_pairs:0})
  load.mockResolvedValue(gallery([data]))
  await click('撤銷例外',modal())
  await click('確認執行')
  expect(review).toHaveBeenCalledWith(1,data.sha256,pair,false)
  expect(modal().textContent).toContain('允許這兩張共用')
})

it('requires preview before desktop clipboard add and preserves selected side and slot',async()=>{
  const bridge=vi.fn().mockResolvedValue({mime:'image/png',base64:'YWJj'})
  vi.stubGlobal('pywebview',{api:{read_clipboard_image:bridge}})
  const upload=vi.spyOn(api,'importPhoto').mockResolvedValue(item(2))
  await open()
  expect(bridge).not.toHaveBeenCalled()
  const right=modal().querySelectorAll('.cmp-wall')[1]
  await click('＋ 貼上',right.querySelectorAll('.cmp-slot')[2])
  expect(bridge).toHaveBeenCalledOnce()
  expect(upload).not.toHaveBeenCalled()
  await click('確認儲存',document.querySelector('.cmp-upload')!)
  expect(upload).toHaveBeenCalledWith(2,'後',expect.any(File),undefined,false,'rev2')
  expect(updated).toHaveBeenCalledWith(item(2))
})

it('prevents writes during scanning and keeps read-only preview accessible', async()=>{
  vi.spyOn(api,'categories').mockResolvedValue([])
  vi.spyOn(api,'duplicateScanStatus').mockResolvedValue({state:'running',total:10,done:1} as never)
  vi.spyOn(api,'duplicateGallery').mockResolvedValue(gallery([group([1,2])]))
  await act(async()=>root.render(panel()))
  await click('查看設備照片')
  for (const label of ['＋ 貼上','換圖','貼上取代','刪除','允許這兩張']) {
    expect(button(label,modal()).disabled).toBe(true)
  }
  expect(modal().querySelector<HTMLButtonElement>('.cmp-image')!.disabled).toBe(false)
})
