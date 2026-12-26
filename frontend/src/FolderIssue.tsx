import type { CategoryDefinition, IssueLabel, TreeNode } from './types'

const aliases: Record<string, string> = { 瓶身超過10年: '瓶身超過十年', 壓力錶故障: '錶壞', 壓力錶壞: '錶壞' }
const normalize = (name: string) => Object.prototype.hasOwnProperty.call(aliases, name) ? aliases[name] : name
const suffix = /^(.+?)(?:\(([^()（）]+)\)|（([^()（）]+)）)$/

export function suggestions(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap(n => n.issue_suggestion ? [n] : suggestions(n.children ?? []))
}

export function folderIssue(name: string, category: CategoryDefinition | undefined, labels: IssueLabel[]) {
  const rules = category?.slot_rules ?? []
  const disabled = new Set(labels.filter(l => !l.active).map(l => l.name))
  const choices = [...new Set([...rules.map(r => r.label), ...labels.filter(l => l.active).map(l => l.name)])]
    .filter(key => !disabled.has(key) && !/[()（）<>:"/\\|?*]/.test(key))
    .filter((key, _, options) => normalize(key) === key || !options.includes(normalize(key)))
  const match = suffix.exec(name.trim())
  const note = (match?.[2] || match?.[3] || '').trim()
  const selected = choices.find(key => key === note) ?? choices.find(key => normalize(key) === normalize(note)) ?? ''
  const slots = rules.find(r => r.enabled && r.label === normalize(note))?.slots ?? category?.slots ?? []
  return { choices, selected, slots, note, base: selected && match ? match[1].trimEnd() : name }
}

export function FolderIssue({ name, category, labels, change, sync, setSync, original, busy }: {
  name: string; category?: CategoryDefinition; labels: IssueLabel[]; change: (value: string) => void
  sync: boolean; setSync: (enabled: boolean) => void; original?: string; busy: boolean
}) {
  const { choices, selected, slots, base, note } = folderIssue(name, category, labels)
  const removing = !note && original && folderIssue(original, category, labels).selected
  return <div className="folder-issue">
    <label>資料夾異常
      <select value={selected} disabled={busy || !base.trim()} onChange={e => {
        change(base.trim() + (e.target.value ? '(' + e.target.value + ')' : ''))
        setSync(true)
      }}>
        <option value="">無異常</option>
        {choices.map(choice => <option key={choice}>{choice}</option>)}
      </select>
    </label>
    <span>{name || '請輸入設備編號'}　{slots.join(' → ')}</span>
    {(selected || removing) && <label className="issue-sync"><input type="checkbox" checked={sync}
      disabled={busy} onChange={e => setSync(e.target.checked)} />
      {removing ? '同步清除設備異常' : '同步登記設備異常統計'}</label>}
  </div>
}
