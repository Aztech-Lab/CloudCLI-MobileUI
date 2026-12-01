import { lazyComponent } from '@/shared/lazyComponent';

export { useBrowserUseEnabled } from '@/modules/browser-use/hooks/useBrowserUseEnabled';

// [local] A chunk of its own, off the first screen (docs/fork/LAUNCH.md).
export const BrowserUsePanel = lazyComponent(() => import('@/modules/browser-use/BrowserUsePanel'), { preload: 'idle' });
