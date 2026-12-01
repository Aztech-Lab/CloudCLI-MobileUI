import { lazyComponent } from '@/shared/lazyComponent';

export { default as NextTaskBanner } from '@/modules/task-master/NextTaskBanner';
export { TaskMasterProvider } from '@/modules/task-master/context/TaskMasterProvider';
export { useTaskMaster } from '@/modules/task-master/context/TaskMasterContext';
export { TasksSettingsProvider } from '@/modules/task-master/context/TasksSettingsProvider';
export { useTasksSettings } from '@/modules/task-master/context/TasksSettingsContext';
export { useTaskMasterProjectSync } from '@/modules/task-master/hooks/useTaskMasterProjectSync';

// [local] The panel, with the PRD editor and its CodeMirror, is a chunk of its own, off the
// first screen (docs/fork/LAUNCH.md).
export const TaskMasterPanel = lazyComponent(() => import('@/modules/task-master/TaskMasterPanel'), { preload: 'idle' });
