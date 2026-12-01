import { lazyComponent } from '@/shared/lazyComponent';

// [local] A chunk of its own, off the first screen (docs/fork/LAUNCH.md).
export const VersionUpgradeModal = lazyComponent(
  () => import('@/modules/version-upgrade/VersionUpgradeModal').then((module) => ({ default: module.VersionUpgradeModal })),
  { preload: 'idle' },
);
