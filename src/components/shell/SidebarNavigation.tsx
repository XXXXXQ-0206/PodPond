import { Activity, BarChart3, Box, Network, Settings, ShieldCheck, Wrench } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ConsoleContextValue } from '../../state/ConsoleContext';

type Page = ConsoleContextValue['page'];

const items: { page: Page; label: string; icon: typeof Activity }[] = [
  { page: 'agent', label: 'Agent 工作台', icon: Network },
  { page: 'events', label: '故障事件', icon: Activity },
  { page: 'workloads', label: '集群', icon: Box },
  { page: 'tools', label: '工具', icon: Wrench },
  { page: 'audit', label: '安全审计与 Watchdog', icon: ShieldCheck },
  { page: 'benchmark', label: '实验对比', icon: BarChart3 },
];

export function SidebarNavigation({ page, setPage }: { page: Page; setPage: (page: Page) => void }) {
  return (
    <nav className="nav-rail" aria-label="主导航">
      {items.map(({ page: target, label, icon: Icon }) => <button key={target} title={label} aria-label={label} aria-current={page === target ? 'page' : undefined} className={`nav-button ${page === target ? 'active' : ''}`} onClick={() => setPage(target)}><Icon size={16} /></button>)}
      <span className="grow" />
      <button className={'nav-button ' + (page === 'settings' ? 'active' : '')} aria-label="设置" title="设置" aria-current={page === 'settings' ? 'page' : undefined} onClick={() => setPage('settings')}><Settings size={16} /></button>
    </nav>
  );
}

export function AppPage({ children, page }: { children: ReactNode; page: Page }) {
  return <div className={`page-area page-${page}`}>{children}</div>;
}
