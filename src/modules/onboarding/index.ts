import { lazyComponent } from '@/shared/lazyComponent';

// [local] Shown once, before the app, so it is fetched only then (docs/fork/LAUNCH.md).
export const Onboarding = lazyComponent(() => import('@/modules/onboarding/Onboarding'), { preload: 'render' });
