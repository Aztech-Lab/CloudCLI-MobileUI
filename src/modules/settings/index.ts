import { lazyComponent } from '@/shared/lazyComponent';

// [local] Settings, with the MCP, skills and provider-login pages it opens, is a chunk of its
// own, off the first screen (docs/fork/LAUNCH.md).
export const Settings = lazyComponent(() => import('@/modules/settings/Settings'), { preload: 'idle' });
