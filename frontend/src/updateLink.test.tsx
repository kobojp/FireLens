// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { SettingsView } from './SettingsView'
import type { AppInfo, AppSettings } from './types'

it.each([true, false])('offers manual download before checking or after failure (enabled=%s)', enabled => {
  const appInfo = {
    version: 'test', cache_size_bytes: 0, online_update_enabled: enabled,
    last_update: enabled ? null : { phase: 'rolled_back' },
  } as AppInfo
  const page = document.createElement('div')
  page.innerHTML = renderToStaticMarkup(<SettingsView roots={[]} categories={[]}
    settings={{} as AppSettings} appInfo={appInfo} onSettingsChanged={vi.fn()}
    onRootsChanged={vi.fn()} onCategoriesChanged={vi.fn()} />)
  const panel = Array.from(page.querySelectorAll('section')).find(section =>
    section.querySelector('h2')?.textContent === '線上更新')!
  const link = panel.lastElementChild?.querySelector('a')
  expect(link?.href).toBe('https://github.com/kobojp/FireLens/releases')
  expect(link?.target).toBe('_blank')
  expect(link?.relList.contains('noreferrer')).toBe(true)
  expect(link?.textContent).toContain('GitHub Releases')
})
