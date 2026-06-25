// ============================================================
// App — 应用根：状态机路由 + 底部导航（梦幻粉主题）
// 状态机：IDLE(Home/History/Settings) → READY(Preview) → PLAYING(Player) → FINISHED(Landing)
// IDLE 下用底部导航三 tab：首页 / 历史 / 设置
// ============================================================
import { useEffect, useState } from 'react';
import { Home as HomeIcon, History as HistoryIcon, Settings as SettingsIcon } from 'lucide-react';
import { useAppStore } from '@/state/store';
import { HomePage } from '@/pages/HomePage';
import { PreviewPage } from '@/pages/PreviewPage';
import { PlayerPage } from '@/pages/PlayerPage';
import { HistoryPage } from '@/pages/HistoryPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { LandingPage } from '@/pages/LandingPage';
import { cn } from '@/lib/utils';

// IDLE 下的三个 tab
type IdleTab = 'home' | 'history' | 'settings';

function App() {
  const appState = useAppStore((s) => s.appState);
  // IDLE 阶段内部 tab 切换（不进状态机，纯本地）
  const [idleTab, setIdleTab] = useState<IdleTab>('home');

  // 进入播放/预览/着陆后，回 IDLE 时默认回首页
  useEffect(() => {
    if (appState === 'IDLE') {
      // 保持当前 tab，不强制重置
    }
  }, [appState]);

  // ---- 状态机路由 ----
  // PLAYING / FINISHED 为全屏覆盖层，不显示底部导航
  if (appState === 'PLAYING') {
    return <PlayerPage />;
  }
  if (appState === 'FINISHED') {
    return <LandingPage />;
  }
  if (appState === 'READY') {
    return <PreviewPage />;
  }

  // ---- IDLE / COMPILING：显示底部导航 + 当前 tab 内容 ----
  return (
    <div className="flex h-full w-full flex-col bg-bg">
      {/* 内容区（可滚动） */}
      <main className="flex-1 overflow-y-auto pb-20">
        {idleTab === 'home' && <HomePage />}
        {idleTab === 'history' && <HistoryPage />}
        {idleTab === 'settings' && <SettingsPage />}
      </main>

      {/* 底部导航（固定，≥44px 触控目标） */}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 backdrop-blur-md"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        <div className="mx-auto flex max-w-md items-stretch justify-around">
          <NavTab
            active={idleTab === 'home'}
            onClick={() => setIdleTab('home')}
            icon={<HomeIcon className="size-5" />}
            label="首页"
          />
          <NavTab
            active={idleTab === 'history'}
            onClick={() => setIdleTab('history')}
            icon={<HistoryIcon className="size-5" />}
            label="历史"
          />
          <NavTab
            active={idleTab === 'settings'}
            onClick={() => setIdleTab('settings')}
            icon={<SettingsIcon className="size-5" />}
            label="设置"
          />
        </div>
      </nav>
    </div>
  );
}

// 底部导航 tab 项（≥44×44 触控目标）
function NavTab({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex min-h-[56px] flex-1 flex-col items-center justify-center gap-1 transition-colors',
        active ? 'text-accent' : 'text-text-muted hover:text-text',
      )}
    >
      {icon}
      <span className="text-xs font-medium">{label}</span>
    </button>
  );
}

export default App;
