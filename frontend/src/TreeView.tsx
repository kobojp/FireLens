import { useEffect, useMemo, useRef } from 'react'
import { branchPathKey } from './tree'
import type { TreeNode } from './types'

export type TreeCreatePath = TreeNode[]

type Props = {
  nodes: TreeNode[]
  selectedId: number | null
  onSelectItem: (node: TreeNode) => void
  onFolderAction?: (path: TreeCreatePath, action: FolderAction) => void
  actionsDisabled?: boolean
  onCreate?: (path: TreeCreatePath) => void
  expandedPaths?: readonly string[]
  onToggle?: (pathKey: string) => void
  revealPath?: string | null
}

function statusMark(status?: string): string {
  switch (status) {
    case 'complete': return '●'
    case 'legacy': return '◐'
    case 'empty': return '○'
    case 'partial': return '◒'
    default: return '·'
  }
}

const ADD_LABELS: Record<string, string> = {
  category: '新增年份',
  year: '新增月份／批次',
  period: '新增棟別',
  building: '新增設備編號',
}

export type FolderAction = 'rename' | 'move' | 'open' | 'delete'

function FolderButtons({ path, onFolderAction, actionsDisabled }: Pick<Props, 'onFolderAction' | 'actionsDisabled'> & {
  path: TreeCreatePath
}) {
  const node = path[path.length - 1]
  if (!onFolderAction || node.type === 'category') return null
  if (node.type !== 'item' && path.some(n => ['(未分類)', '(未分棟)'].includes(n.label))) return null
  const actions: FolderAction[] = node.type === 'item' ? ['rename', 'move', 'open', 'delete'] : ['rename', 'delete']
  const titles = {
    rename: '更改資料夾名稱', move: '移動設備', open: '開啟資料夾',
    delete: node.type === 'item' ? '刪除設備資料夾' : '刪除空資料夾',
  }
  return <span className="tree-tools">
    {actions.map(action => {
      const title = titles[action]
      return <button key={action} type="button" className={'tree-' + action} title={title}
        aria-label={node.label + '：' + title} disabled={actionsDisabled}
        onClick={event => {
          event.preventDefault()
          event.stopPropagation()
          onFolderAction(path, action)
        }}>
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {action === 'move' && <path d="M4 4v10a2 2 0 0 0 2 2h14m-6-6 6 6-6 6" />}
          {action === 'open' && <path d="M3 19V5a1 1 0 0 1 1-1h5l3 3h7a1 1 0 0 1 1 1v3M3 19l3-8h16l-3 8z" />}
          {action === 'rename' && <path d="M4 16 16.5 3.5a2.8 2.8 0 0 1 4 4L8 20l-5 1zM14 6l4 4" />}
          {action === 'delete' && <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />}
        </svg>
      </button>
    })}
  </span>
}

function Branch({
  node, selectedId, onSelectItem, openKeys, onToggle, onCreate, parents, revealPath, onFolderAction, actionsDisabled,
}: { node: TreeNode, parents: TreeCreatePath, openKeys?: ReadonlySet<string> } & Omit<Props, 'nodes' | 'expandedPaths'>) {
  const path = [...parents, node]
  const pathKey = branchPathKey(path)
  if (node.type === 'item') {
    return (
      <div className="tree-item-row">
        <button type="button" data-tree-path={pathKey} className={`tree-item ${node.id === selectedId ? 'selected' : ''}`}
          onClick={() => onSelectItem(node)} aria-pressed={node.id === selectedId}>
          <span aria-hidden="true">{statusMark(node.status)}</span>
          <span>{node.label}</span>
        </button>
        <FolderButtons path={path} onFolderAction={onFolderAction} actionsDisabled={actionsDisabled} />
        <small aria-label="照片張數">{node.photo_count ?? 0}</small>
      </div>
    )
  }
  const open = openKeys ? openKeys.has(pathKey) : node.type === 'category'
  return (
    <details data-tree-path={pathKey} open={open}
      className={`tree-branch ${node.type}${revealPath === pathKey ? ' tree-newly-created' : ''}`}>
      <summary aria-current={revealPath === pathKey ? 'location' : undefined}
        onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return
        event.preventDefault()
        onToggle?.(pathKey)
      }} onContextMenu={(event) => {
        if (!onCreate) return
        event.preventDefault()
        onCreate(path)
      }}>
        <span>{node.label}</span>
        <FolderButtons path={path} onFolderAction={onFolderAction} actionsDisabled={actionsDisabled} />
        {onCreate && <button type="button" className="tree-add-button" title={ADD_LABELS[node.type]}
          aria-label={`${node.label}：${ADD_LABELS[node.type]}`}
          onClick={(event) => { event.preventDefault(); event.stopPropagation(); onCreate(path) }}>＋</button>}
      </summary>
      <div className="tree-children">
        {node.children?.map((child) => (
          <Branch key={`${child.type}:${child.key}`} node={child} parents={path}
            selectedId={selectedId} onSelectItem={onSelectItem} openKeys={openKeys}
            onToggle={onToggle} revealPath={revealPath}
            onCreate={onCreate} onFolderAction={onFolderAction} actionsDisabled={actionsDisabled} />
        ))}
      </div>
    </details>
  )
}

export function TreeView({
  nodes, selectedId, onSelectItem, onCreate, onFolderAction, actionsDisabled,
  expandedPaths, onToggle, revealPath,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const openKeys = useMemo(() => expandedPaths && new Set(expandedPaths), [expandedPaths])
  useEffect(() => {
    if (!revealPath) return
    const element = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>('[data-tree-path]') ?? [],
    ).find((node) => node.dataset.treePath === revealPath)
    if (element) element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [nodes, revealPath, expandedPaths])
  if (nodes.length === 0) return <p className="muted">尚無掃描結果</p>
  return (
    <div className="tree-view" ref={containerRef} tabIndex={0} role="region" aria-label="可捲動設備清單">
      {nodes.map((node) => (
        <Branch key={`${node.type}:${node.key}`} node={node} parents={[]}
          selectedId={selectedId} onSelectItem={onSelectItem}
          openKeys={openKeys}
          onToggle={onToggle} revealPath={revealPath} onCreate={onCreate} onFolderAction={onFolderAction} actionsDisabled={actionsDisabled} />
      ))}
    </div>
  )
}
