import { Injectable } from '@nestjs/common';

import { AI_COST_ALERT_JOB } from './ai-cost-alert';

export interface AiJobContext {
  readonly aiJobId: string;
  /** Who asked (the job's creator), for usage records. */
  readonly userId: string;
  readonly signal: AbortSignal;
}

/** Runs one kind of `ai` job and returns ids of what it produced (stored as the job's `result`). */
export type AiJobHandler = (
  data: Record<string, unknown>,
  context: AiJobContext,
) => Promise<Record<string, unknown>>;

/**
 * Handlers of the `ai` queue by job name (D-130). Feature modules register theirs on init in the worker; one processor
 * consumes the queue (BullMQ gives every job of a queue to its workers, D-085) and dispatches here.
 */
@Injectable()
export class AiJobRegistry {
  private readonly handlers = new Map<string, AiJobHandler>();
  private readonly systemHandlers = new Map<string, SystemJobHandler>();

  register(type: string, handler: AiJobHandler): void {
    this.assertFree(type);
    this.handlers.set(type, handler);
  }

  /** Work the system starts on its own (embeddings, D-271): no AiJob row, no creator, nobody is told. */
  registerSystem(type: string, handler: SystemJobHandler): void {
    this.assertFree(type);
    this.systemHandlers.set(type, handler);
  }

  get(type: string): AiJobHandler | undefined {
    return this.handlers.get(type);
  }

  system(type: string): SystemJobHandler | undefined {
    return this.systemHandlers.get(type);
  }

  private assertFree(type: string): void {
    // The platform cost check runs under this name outside any office (D-144): no feature may use it.
    if (type === AI_COST_ALERT_JOB) throw new Error(`AI job type reserved: ${type}`);
    if (this.handlers.has(type) || this.systemHandlers.has(type)) {
      throw new Error(`AI job handler already registered: ${type}`);
    }
  }
}

export type SystemJobHandler = (
  data: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<Record<string, unknown>>;
