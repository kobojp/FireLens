import { useLayoutEffect, useRef, type ReactNode } from 'react'

/**
 * Keep an already visited workspace mounted while another tab is active.
 * Do not use conditional children here: unmounting loses form/query/results state.
 */
export type RetainableTab = 'quality' | 'duplicates' | 'reconcile' | 'statistics'
export type VisitedTabs = Record<RetainableTab, boolean>

export const initialVisitedTabs: VisitedTabs = { quality: false, duplicates: false, reconcile: false, statistics: false }

export function withVisitedTab(previous: VisitedTabs, tab: string): VisitedTabs {
  if (tab !== 'quality' && tab !== 'duplicates' && tab !== 'reconcile' && tab !== 'statistics') return previous
  return previous[tab] ? previous : { ...previous, [tab]: true }
}

export function RetainedView({ visible, children }: {
  visible: boolean
  children: ReactNode
}) {
  const scrollTop = useRef(0)
  useLayoutEffect(() => {
    if (!visible) return
    if (window.scrollY !== scrollTop.current) window.scrollTo(0, scrollTop.current)
    const remember = () => { scrollTop.current = window.scrollY }
    window.addEventListener('scroll', remember)
    return () => window.removeEventListener('scroll', remember)
  }, [visible])
  return (
    <div
      className="retained-view"
      hidden={!visible}
      inert={!visible}
      aria-hidden={!visible}
      style={{ display: visible ? 'contents' : 'none' }}
    >
      {children}
    </div>
  )
}
