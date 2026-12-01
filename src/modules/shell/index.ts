import { lazyComponent } from '@/shared/lazyComponent';

// [local] xterm and its addons are a chunk of their own, off the first screen (docs/fork/LAUNCH.md).
export const Shell = lazyComponent(() => import('@/modules/shell/Shell'), { preload: 'idle' });
