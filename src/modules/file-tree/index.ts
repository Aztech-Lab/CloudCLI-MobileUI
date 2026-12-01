import { lazyComponent } from '@/shared/lazyComponent';

// [local] A chunk of its own, off the first screen (docs/fork/LAUNCH.md).
export const FileTree = lazyComponent(() => import('@/modules/file-tree/FileTree'), { preload: 'idle' });
