import type { ChatMessage } from '@/shared/types';

/**
 * [local] The first line of a thinking summary, markdown markers dropped, for the
 * one-line thinking row ("Thought 14s · <this>").
 */
export function firstThinkingLine(text: string): string {
  const line = text.split('\n').map((candidate) => candidate.trim()).find(Boolean) ?? '';
  return line.replace(/^(#{1,6}\s+|[-*>]\s+)/, '').replace(/\*\*|__|`/g, '');
}

/**
 * Whole seconds Claude spent thinking: from what it was answering — the tool
 * result it read, else the message before — to the thinking block, which
 * arrives once the thinking is done. Undefined under a second, or when the
 * transcript has no usable timestamps for it.
 */
export function thinkingSeconds(thinking: ChatMessage, previous: ChatMessage | null | undefined): number | undefined {
  const started = previous?.toolResult?.timestamp ?? previous?.timestamp;
  if (started === undefined) return undefined;
  const seconds = Math.round((new Date(thinking.timestamp).getTime() - new Date(started).getTime()) / 1000);
  return Number.isFinite(seconds) && seconds >= 1 ? seconds : undefined;
}
