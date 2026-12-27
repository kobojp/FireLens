import { describe, expect, it } from 'vitest'
// @ts-expect-error Node fs is used by Vitest to inspect the UI layout source.
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const tree = readFileSync(new URL('./TreeView.tsx', import.meta.url), 'utf8')

describe('M18-G independently scrolling photo-browser columns', () => {
  it('constrains only browse mode to viewport height', () => {
    expect(app).toContain("view === 'browse' ? ' browse-layout' : ''")
    expect(css).toMatch(/\.app-shell\.browse-layout\s*\{[^}]*height:\s*100dvh;[^}]*overflow:\s*hidden/s)
    expect(css).toMatch(/\.browse-layout \.workspace\s*\{[^}]*min-height:\s*0;[^}]*overflow:\s*hidden/s)
    expect(css).not.toMatch(/(?:^|\n)\.app-shell\s*\{[^}]*overflow:\s*hidden/s)
  })

  it('keeps the information toggle beside the photo wall at narrow widths', () => {
    expect(css).toContain('body:has(.app-shell.browse-layout) { min-width: 0;')
    expect(css).toContain('grid-template-columns: var(--browse-columns) clamp(190px, 24%, 260px)')
    expect(css).toContain('.browse-layout .photo-panel > .panel-title > div { flex-wrap: wrap; }')
  })

  it('leaves space for device codes and all four actions in a narrow tree', () => {
    expect(css).toContain('.tree-view { container-type: inline-size;')
    expect(css).toContain('@container (max-width: 265px)')
    expect(css).toContain('.tree-children { margin-left: 4px; padding-left: 3px; }')
    expect(css).toContain('.tree-item-row .tree-tools { display: grid; grid-template-columns: repeat(2, 24px); }')
  })

  it('keeps tree title and search static while list itself scrolls', () => {
    expect(app).toContain('className="panel tree-panel"')
    expect(app).toContain('className="tree-search"')
    expect(app).toContain('<TreeView key={rootId')
    expect(css).toMatch(/\.browse-layout \.tree-panel\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden/s)
    expect(css).toMatch(/\.browse-layout \.tree-panel \.tree-view\s*\{[^}]*flex:\s*1;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior-y:\s*contain/s)
    expect(tree).toContain('tabIndex={0} role="region" aria-label="可捲動設備清單"')
    expect(css).toContain('.browse-layout .tree-panel .tree-view:focus-visible')
  })

  it('limits the fading backgrounds to the three folder headings and preserves new-folder highlights', () => {
    expect(tree).toContain('tree-branch ${node.type}')
    for (const [level, rgb, opacity] of [
      ['year', '65 123 204', '.23'],
      ['period', '40 161 148', '.18'],
      ['building', '204 148 71', '.125'],
    ]) {
      const rule = css.split('.tree-branch.' + level + ' > summary {')[1]?.split('}')[0]
      expect(rule).toContain('--tone: var(--tree-' + level + ', ' + rgb + ')')
      expect(rule).toContain('--level: ' + opacity)
    }
    const scope = '.tree-panel .tree-branch:is(.year, .period, .building):not(.tree-newly-created) > summary'
    const gradient = css.split(scope + ' {')[1]?.split('}')[0]
    expect(gradient).toContain('linear-gradient(90deg')
    expect(gradient).toContain('rgb(var(--tone) / 0) 96%')
    expect(css).toContain('html[data-theme="dark"] .tree-panel')
    expect(css).toContain('html:not([data-theme]) .tree-panel')
  })

  it('keeps information cards readable in explicit and system dark modes', () => {
    for (const theme of ['html[data-theme="dark"]', 'html:not([data-theme])']) {
      expect(css).toContain(theme + ' .info-panel :is(.item-info, .scan-summary) { background: #30353b; }')
      expect(css).toContain(theme + ' .info-panel .notice { background: #40332b;')
      expect(css).toContain(theme + ' .info-panel p { color: #cbd5e1; }')
    }
  })

  it('scrolls photo and information panels separately and resets photo scroll on selection', () => {
    expect(css).toMatch(/\.browse-layout \.workspace > \.panel\s*\{[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior-y:\s*contain/s)
    expect(app).toContain('className="panel photo-panel" ref={photoPanelRef}')
    expect(app).toContain('if (photoPanelRef.current) photoPanelRef.current.scrollTop = 0')
    expect(app).toContain('className="panel info-panel"')
    expect(app).toContain('rootId === null ? undefined : expandedByRoot[rootId]')
    expect(app).toContain('expandedPaths={expandedPaths}')
  })
})
