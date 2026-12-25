import { h } from './dom.js';
import { iconEl } from './icons.js';
import { isEnglish, onLocaleChange } from './i18n.js';

function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${Math.round(num)} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 全局非侵入式更新提示条：
 * - 发现新版本、下载中、已就绪、被活动任务阻断或 macOS 手动引导期间温和浮现；
 * - 不改变工作台原生画布布局，不抢焦点，支持随时关闭本轮提醒或跳转设置页查看详情。
 */
export function mountUpdateBanner(host, options = {}) {
  const desktop = window.stonemarkDesktop;
  if (!desktop || typeof desktop.getUpdateState !== 'function') return () => {};

  const banner = h('aside', {
    class: 'c-update-banner',
    role: 'status',
    'aria-live': 'polite',
    dataset: { updateBanner: 'true' },
    hidden: true,
  });

  let latestSnapshot = null;
  let dismissedVersion = null;
  let dismissedUpgradedNotice = false;

  const isEn = () => isEnglish();

  function shouldShow(snapshot) {
    if (!snapshot) return false;
    if (document.body?.classList?.contains('c-present-mode')) return false;
    if (snapshot.status === 'available') {
      if (!snapshot.available?.version) return false;
      return dismissedVersion !== snapshot.available.version;
    }
    if (['downloading', 'downloaded', 'checking_guard', 'blocked'].includes(snapshot.status)) {
      return true;
    }
    if (snapshot.status === 'installing' && snapshot.manualInstallOpened) {
      return true;
    }
    if (snapshot.lastInstallNotice?.kind === 'upgraded' && !dismissedUpgradedNotice) {
      return true;
    }
    return false;
  }

  function render() {
    const snap = latestSnapshot;
    if (!shouldShow(snap)) {
      banner.hidden = true;
      banner.replaceChildren();
      return;
    }

    const en = isEn();
    const version = snap.available?.version ? `v${snap.available.version}` : '';
    let title = '';
    let subtitle = '';
    const actions = [];

    if (snap.status === 'available') {
      title = en ? `StoneMark ${version} is available` : `发现新版本 StoneMark ${version}`;
      subtitle = snap.available?.artifactSize
        ? (en
          ? `Package size ${formatBytes(snap.available.artifactSize)} · Click Download when ready`
          : `更新包约 ${formatBytes(snap.available.artifactSize)} · 确认后再下载，不打断当前工作`)
        : (en ? 'Review release notes or download when ready.' : '可查看更新日志，确认后再开始下载。');

      actions.push(
        h('button', {
          type: 'button',
          class: 'c-btn c-primary c-sm',
          text: en ? 'Download' : '下载更新',
          onClick: () => { void desktop.downloadUpdate?.(); },
        }),
        h('button', {
          type: 'button',
          class: 'c-btn c-ghost c-sm',
          text: en ? 'Details' : '查看详情',
          onClick: () => { options.onOpenSettings?.(); },
        }),
        h('button', {
          type: 'button',
          class: 'c-btn c-ghost c-sm',
          text: en ? 'Skip' : '跳过',
          onClick: () => {
            dismissedVersion = snap.available?.version ?? null;
            void desktop.skipUpdateVersion?.(snap.available?.version ?? null);
            render();
          },
        }),
        h('button', {
          type: 'button',
          class: 'c-update-banner-close',
          'aria-label': en ? 'Dismiss' : '关闭提示',
          text: '×',
          onClick: () => {
            dismissedVersion = snap.available?.version ?? null;
            render();
          },
        }),
      );
    } else if (snap.status === 'downloading') {
      const pct = Math.round(snap.progress?.percent ?? 0);
      title = en ? `Downloading ${version} (${pct}%)` : `正在下载 ${version}（${pct}%）`;
      const speed = snap.progress?.bytesPerSecond ? ` · ${formatBytes(snap.progress.bytesPerSecond)}/s` : '';
      const transferred = snap.progress?.total
        ? `${formatBytes(snap.progress.transferred)} / ${formatBytes(snap.progress.total)}${speed}`
        : `${formatBytes(snap.progress?.transferred ?? 0)}${speed}`;
      subtitle = transferred;
      actions.push(
        h('button', {
          type: 'button',
          class: 'c-btn c-ghost c-sm',
          text: en ? 'Cancel' : '取消下载',
          onClick: () => { void desktop.cancelUpdateDownload?.(); },
        }),
      );
    } else if (snap.status === 'downloaded') {
      const isManualDmg = snap.installMode === 'macos_dmg_manual';
      title = en ? `${version} is ready to install` : `新版本 ${version} 已下载并校验完成`;
      subtitle = isManualDmg
        ? (en ? 'Open the DMG image and drag StoneMark into Applications.' : '将执行空闲检查后打开 DMG 映像，拖入「应用程序」即可替换。')
        : (en ? 'StoneMark will verify workspaces are idle before restarting.' : '安装前会自动确认所有工作区与 AI 任务空闲，随后重启完成更新。');
      actions.push(
        h('button', {
          type: 'button',
          class: 'c-btn c-primary c-sm',
          text: isManualDmg
            ? (en ? 'Open Installer' : '打开安装包')
            : (en ? 'Restart & Update' : '立即重启并更新'),
          onClick: () => { void desktop.installUpdate?.(); },
        }),
        h('button', {
          type: 'button',
          class: 'c-btn c-ghost c-sm',
          text: en ? 'Details' : '详情',
          onClick: () => { options.onOpenSettings?.(); },
        }),
      );
    } else if (snap.status === 'checking_guard') {
      title = en ? 'Checking workspace safety…' : '正在检查工作区与任务空闲状态…';
      subtitle = en ? 'Ensuring no recording, export, or AI host task is interrupted.' : '正在确认无录制、导出或 AI 宿主任务运行。';
    } else if (snap.status === 'blocked') {
      title = en ? 'Update paused by active tasks' : '存在活动任务，已暂缓安装更新';
      subtitle = snap.blockers?.[0]?.message || (en ? 'Finish active tasks and try again.' : '请先结束当前活动任务后重试。');
      actions.push(
        h('button', {
          type: 'button',
          class: 'c-btn c-primary c-sm',
          text: en ? 'Retry' : '重试安装',
          onClick: () => { void desktop.installUpdate?.(); },
        }),
        h('button', {
          type: 'button',
          class: 'c-btn c-ghost c-sm',
          text: en ? 'View Details' : '查看详情',
          onClick: () => { options.onOpenSettings?.(); },
        }),
      );
    } else if (snap.status === 'installing' && snap.manualInstallOpened) {
      title = en ? 'Installer DMG opened' : '已打开 DMG 安装映像';
      subtitle = en
        ? 'Drag StoneMark into Applications to replace, then relaunch.'
        : '请将 StoneMark 拖入「应用程序」覆盖旧版，然后重新启动。';
      actions.push(
        h('button', {
          type: 'button',
          class: 'c-btn c-primary c-sm',
          text: en ? 'Quit StoneMark' : '退出 StoneMark',
          onClick: () => { void desktop.quitForManualUpdate?.(); },
        }),
      );
    } else if (snap.lastInstallNotice?.kind === 'upgraded') {
      title = en
        ? `Updated to v${snap.lastInstallNotice.currentVersion}`
        : `已成功更新至 v${snap.lastInstallNotice.currentVersion}`;
      subtitle = en ? 'Previous update cache has been cleaned up.' : '旧版本更新缓存已自动清理完成。';
      actions.push(
        h('button', {
          type: 'button',
          class: 'c-update-banner-close',
          'aria-label': en ? 'Dismiss' : '关闭提示',
          text: '×',
          onClick: () => {
            dismissedUpgradedNotice = true;
            render();
          },
        }),
      );
    }

    const content = [
      h('div', { class: 'c-update-banner-icon' }, [iconEl('sparkles', { size: 15 })]),
      h('div', { class: 'c-update-banner-copy' }, [
        h('strong', { text: title }),
        subtitle ? h('span', { class: 'c-update-banner-sub', text: subtitle }) : null,
        snap.status === 'downloading'
          ? h('div', { class: 'c-update-progress-track' }, [
              h('div', {
                class: 'c-update-progress-fill',
                style: { width: `${Math.max(2, Math.min(100, snap.progress?.percent ?? 0))}%` },
              }),
            ])
          : null,
      ].filter(Boolean)),
      h('div', { class: 'c-update-banner-actions' }, actions),
    ];

    banner.replaceChildren(...content);
    banner.hidden = false;
  }

  host.append(banner);

  const unsubUpdate = desktop.onUpdateState?.((snapshot) => {
    latestSnapshot = snapshot;
    if (snapshot?.status === 'available' && snapshot.available?.version && dismissedVersion !== snapshot.available.version) {
      dismissedVersion = null;
    }
    render();
  });

  const unsubLocale = onLocaleChange(() => render());

  void Promise.resolve(desktop.getUpdateState()).then((snapshot) => {
    latestSnapshot = snapshot;
    render();
  }).catch(() => undefined);

  return () => {
    unsubUpdate?.();
    unsubLocale?.();
    banner.remove();
  };
}
