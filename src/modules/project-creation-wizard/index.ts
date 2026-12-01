import { lazyComponent } from '@/shared/lazyComponent';

// [local] A chunk of its own, off the first screen (docs/fork/LAUNCH.md).
export const ProjectCreationWizard = lazyComponent(
  () => import('@/modules/project-creation-wizard/ProjectCreationWizard'),
  { preload: 'idle' },
);
