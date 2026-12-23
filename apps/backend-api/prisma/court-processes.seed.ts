import { COURT_PROCESS_DRAFTS } from './court-processes.drafts';
import { uuidV7 } from '../src/common/ids/uuid-v7';
import type { PrismaClient } from '../src/generated/prisma/client';
import type { CourtType, Jurisdiction } from '../src/generated/prisma/enums';

type Step = readonly [nameEn: string, nameAr: string, typicalDurationDays: number];

export interface CourtProcessSeed {
  /** Fixed: the seed key, so a process the platform admin renamed is never inserted again. */
  readonly id: string;
  readonly jurisdiction: Jurisdiction;
  readonly courtType: CourtType;
  readonly nameEn: string;
  readonly nameAr: string;
  /** The law the steps follow and where it was read; stored as the first step's note (D-293). */
  readonly source?: { readonly en: string; readonly ar: string };
  /** Seeded switched off until a lawyer of the country has reviewed it (D-293). */
  readonly isDraft?: true;
  readonly steps: readonly Step[];
}

const INDICATIVE = {
  en: 'Typical durations are indicative, not legal deadlines. Check the law in force.',
  ar: 'المدد المعتادة استرشادية وليست مواعيد قانونية. يُرجى الرجوع إلى القانون النافذ.',
};

/** The first step's note: the source and the "indicative" warning, Arabic first. */
export const sourceNote = ({ en, ar }: { en: string; ar: string }): string =>
  `المصدر: ${ar}\n${INDICATIVE.ar}\n\nSource: ${en}\n${INDICATIVE.en}`;

/**
 * Platform court processes (MVP-192, D-273): the civil first-instance and appeal processes of Palestine, in outline after
 * the Civil and Commercial Procedure Law No. 2 of 2001; drafts for Jordan and Egypt (D-293). Durations are typical days
 * from the previous step, not statutory deadlines; to be reviewed by the owner with a practising lawyer before launch.
 */
export const COURT_PROCESSES: readonly CourtProcessSeed[] = [
  {
    id: '01938d40-0000-7000-8000-000000000001',
    jurisdiction: 'PALESTINE',
    courtType: 'FIRST_INSTANCE',
    nameEn: 'Civil claim — first instance',
    nameAr: 'دعوى حقوقية — محكمة البداية',
    steps: [
      ['File the statement of claim and pay the fees', 'تسجيل لائحة الدعوى ودفع الرسوم', 0],
      ['Serve the claim on the defendant', 'تبليغ لائحة الدعوى إلى المدعى عليه', 14],
      ['Defendant files the statement of defence', 'تقديم اللائحة الجوابية من المدعى عليه', 15],
      ['First hearing and exchange of pleadings', 'الجلسة الأولى وتبادل اللوائح', 30],
      ['Evidence: documents, witnesses and experts', 'تقديم البيّنات وسماع الشهود والخبرة', 90],
      ['Closing pleadings', 'المرافعات الختامية', 30],
      ['Judgment', 'صدور الحكم', 30],
      ['Serve the judgment', 'تبليغ الحكم', 14],
      ['Appeal period ends', 'انقضاء مدة الطعن بالاستئناف', 30],
      ['File the judgment for enforcement', 'تقديم الحكم إلى دائرة التنفيذ', 14],
    ],
  },
  {
    id: '01938d40-0000-7000-8000-000000000002',
    jurisdiction: 'PALESTINE',
    courtType: 'APPEAL',
    nameEn: 'Civil appeal',
    nameAr: 'استئناف حقوقي',
    steps: [
      ['File the appeal and pay the fees', 'تقديم لائحة الاستئناف ودفع الرسوم', 0],
      ['Serve the appeal on the respondent', 'تبليغ لائحة الاستئناف إلى المستأنف ضده', 14],
      ['Respondent files the answer', 'تقديم اللائحة الجوابية من المستأنف ضده', 15],
      ['Appeal heard (on the papers or by pleading)', 'نظر الاستئناف تدقيقًا أو مرافعة', 45],
      ['Appeal judgment', 'صدور الحكم الاستئنافي', 30],
      ['Serve the judgment', 'تبليغ الحكم', 14],
      ['Cassation period ends', 'انقضاء مدة الطعن بالنقض', 40],
    ],
  },
  ...COURT_PROCESS_DRAFTS,
];

/** Inserts the platform processes that are missing; never touches existing ones (the platform admin edits them). */
export async function seedCourtProcesses(prisma: PrismaClient): Promise<number> {
  let created = 0;
  for (const { steps, source, isDraft, ...process } of COURT_PROCESSES) {
    const { id } = process;
    if ((await prisma.localCourtProcess.count({ where: { id } })) > 0) continue;
    await prisma.localCourtProcess.create({
      data: {
        ...process,
        isActive: !isDraft,
        steps: steps.map(([stepEn, stepAr, typicalDurationDays], index) => ({
          id: uuidV7(),
          nameAr: stepAr,
          nameEn: stepEn,
          description: source && index === 0 ? sourceNote(source) : null,
          typicalDurationDays,
        })),
      },
    });
    created += 1;
  }
  return created;
}
