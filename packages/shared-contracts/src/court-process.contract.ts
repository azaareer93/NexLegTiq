import { COURT_TYPES, JURISDICTIONS } from '@nexlegtiq/shared-types';
import { z } from 'zod';

import { longText, plainText } from './fields.js';
import { FileTypeCodeSchema } from './legal-file-type.contract.js';

/**
 * Local court processes (MVP-192, D-273): ordered step checklists per country and court type, platform rows plus office
 * copies (D-037), and the tracker of one process on a file.
 */

const Name = plainText(150);
export const MAX_PROCESS_STEPS = 50;

/** One step of a library process. `id` is assigned by the server; send it back to keep a step's identity on an edit. */
export const ProcessStepSchema = z.object({
  id: z.uuid(),
  nameAr: Name,
  nameEn: Name,
  description: longText(2000).nullable(),
  /** Typical days from the previous step's completion (or the start) to this one's. */
  typicalDurationDays: z.number().int().min(0).max(3650),
});
export type ProcessStep = z.infer<typeof ProcessStepSchema>;

const StepInputSchema = ProcessStepSchema.extend({
  id: z.uuid().optional(),
  description: longText(2000).nullable().optional(),
});
export type ProcessStepInput = z.input<typeof StepInputSchema>;

/** 1–50 steps, step ids unique. */
const StepsSchema = z
  .array(StepInputSchema)
  .min(1, 'validation.required')
  .max(MAX_PROCESS_STEPS, 'validation.tooLong')
  .refine((steps) => {
    const ids = steps.flatMap((step) => (step.id ? [step.id] : []));
    return new Set(ids).size === ids.length;
  }, 'validation.duplicate');

/** A process as offices and the platform admin read it. `isPlatform` = a platform row, read-only to offices. */
export const CourtProcessSchema = z.object({
  id: z.uuid(),
  isPlatform: z.boolean(),
  jurisdiction: z.enum(JURISDICTIONS),
  courtType: z.enum(COURT_TYPES),
  /** A file-type code of the country (D-261); null = any file type. */
  fileType: z.string().nullable(),
  nameAr: z.string(),
  nameEn: z.string(),
  isActive: z.boolean(),
  steps: z.array(ProcessStepSchema),
  updatedAt: z.iso.datetime(),
});
export type CourtProcess = z.infer<typeof CourtProcessSchema>;

/** `GET /court-processes` and `GET /admin/court-processes`: optional filters. */
export const CourtProcessQuerySchema = z.object({
  courtType: z.enum(COURT_TYPES).optional(),
  fileType: FileTypeCodeSchema.optional(),
});
export type CourtProcessQuery = z.infer<typeof CourtProcessQuerySchema>;

export const AdminCourtProcessQuerySchema = CourtProcessQuerySchema.extend({
  jurisdiction: z.enum(JURISDICTIONS),
});
export type AdminCourtProcessQuery = z.infer<typeof AdminCourtProcessQuerySchema>;

const editable = {
  courtType: z.enum(COURT_TYPES),
  fileType: FileTypeCodeSchema.nullable(),
  nameAr: Name,
  nameEn: Name,
  isActive: z.boolean(),
  steps: StepsSchema,
};

/** `PATCH /court-processes/:id` (an office's own copy) and `PATCH /admin/court-processes/:id`: any subset. */
export const UpdateCourtProcessSchema = z
  .object(editable)
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'validation.required');
export type UpdateCourtProcessRequest = z.input<typeof UpdateCourtProcessSchema>;

/** `POST /admin/court-processes`: a platform process; its country is fixed once created. */
export const CreateCourtProcessSchema = z.object({
  ...editable,
  jurisdiction: z.enum(JURISDICTIONS),
  fileType: editable.fileType.default(null),
  isActive: editable.isActive.default(true),
});
export type CreateCourtProcessRequest = z.input<typeof CreateCourtProcessSchema>;

/** One step of a file's tracker: the snapshot of the process step, its completion and its expected date. */
export const TrackedStepSchema = ProcessStepSchema.extend({
  /** The office's calendar date the step was completed (D-092); null while not done. */
  completedOn: z.iso.date().nullable(),
  completedBy: z.object({ id: z.uuid(), fullName: z.string() }).nullable(),
  note: z.string().nullable(),
  /** Previous completion (or the start, or the previous expected date) plus the typical duration; null once done. */
  expectedOn: z.iso.date().nullable(),
  isCurrent: z.boolean(),
  /** The current step, past its expected date. */
  isOverdue: z.boolean(),
});
export type TrackedStep = z.infer<typeof TrackedStepSchema>;

export const FileProcessTrackerSchema = z.object({
  id: z.uuid(),
  /** The library process it was started from; null once that process is deleted (the snapshot stays). */
  processId: z.uuid().nullable(),
  courtType: z.enum(COURT_TYPES),
  nameAr: z.string(),
  nameEn: z.string(),
  startedOn: z.iso.date(),
  /** Null once every step is completed. */
  currentStepId: z.uuid().nullable(),
  steps: z.array(TrackedStepSchema),
  updatedAt: z.iso.datetime(),
});
export type FileProcessTracker = z.infer<typeof FileProcessTrackerSchema>;

/** `GET /cases/:id/process`: the file's tracker (null before one is started) and the processes that fit the file. */
export const FileProcessSchema = z.object({
  tracker: FileProcessTrackerSchema.nullable(),
  suggestions: z.array(CourtProcessSchema),
});
export type FileProcess = z.infer<typeof FileProcessSchema>;

/**
 * `PUT /cases/:id/process`: start (or, while no step is completed, replace) the file's process. `startedOn` (today by
 * default, never in the future) lets a file already under way record its real history.
 */
export const StartFileProcessSchema = z.object({
  processId: z.uuid(),
  startedOn: z.iso.date().optional(),
});
export type StartFileProcessRequest = z.infer<typeof StartFileProcessSchema>;

/** `POST /cases/:id/process/steps/:stepId/complete`: today by default; never in the future. */
export const CompleteProcessStepSchema = z.object({
  completedOn: z.iso.date().optional(),
  note: longText(1000).optional(),
});
export type CompleteProcessStepRequest = z.infer<typeof CompleteProcessStepSchema>;
