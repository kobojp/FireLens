import { useState, type ComponentProps } from 'react'
import { DuplicatePhotoPanel } from './DuplicatePhotoPanel'

import type { DirectScan } from './StartupDuplicateScan'

type Props = Omit<ComponentProps<typeof DuplicatePhotoPanel>, 'rootId' | 'onRootChange' | 'indexing'> & {
  defaultRootId: number | null
  directScans?: Record<number, DirectScan>
  guidedRootId?: number | null
  indexingRootId?: number | null
}

export function DuplicatePhotoView({ defaultRootId, guidedRootId, indexingRootId, directScans, ...props }: Props) {
  const [selected, setSelected] = useState(defaultRootId)
  const guided = props.guideTicket != null && guidedRootId != null
  const rootId = guided ? guidedRootId : props.roots.some(root => root.id === selected)
    ? selected : props.roots[0]?.id ?? null
  return <section className="panel quality-page duplicate-page">
    <DuplicatePhotoPanel {...props} key={rootId} rootId={rootId}
      directPhase={rootId === null ? undefined : directScans?.[rootId]?.phase}
      indexing={rootId !== null && indexingRootId === rootId} onRootChange={setSelected} />
  </section>
}
