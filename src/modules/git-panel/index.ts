import { lazyComponent } from '@/shared/lazyComponent';

// [local] A chunk of its own, off the first screen (docs/fork/LAUNCH.md).
export const GitPanel = lazyComponent(() => import('@/modules/git-panel/GitPanel'), { preload: 'idle' });
