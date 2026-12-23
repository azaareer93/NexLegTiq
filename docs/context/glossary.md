# Glossary (EN ↔ AR, MSA) and domain terms

Use these exact Arabic terms in i18n files and AI prompts. Add new terms here first, then use them.

| English | Arabic | Code term |
|---|---|---|
| Legal file / Case | ملف قانوني / الدعوى | `LegalFile` (UI: "Case"/"ملف") || Case number (office) | رقم الملف | `fileNumber` |
| Court case number | رقم الدعوى في المحكمة | `courtCaseNumber` |
| Client | الموكل / العميل | `Client` |
| Party | طرف | `Party` |
| Plaintiff | المدعي | `PLAINTIFF` |
| Defendant | المدعى عليه | `DEFENDANT` |
| Appellant | المستأنف | `APPELLANT` |
| Respondent | المستأنف ضده (Jordan: المستأنف عليه) | `RESPONDENT` |
| Prosecution / Public prosecutor | النيابة العامة / وكيل النيابة | `PROSECUTION`, `PublicProsecutor` |
| Judge | القاضي | `Judge` |
| Court process | إجراء قضائي | `LocalCourtProcess` (D-273) |
| Court process step | مرحلة | step of a `LocalCourtProcess` / `FileProcessTracker` |
| Court | المحكمة | `Court` |
| Hearing / Session | الجلسة | `Session` (type `HEARING`) |
| Adjourned | مؤجلة | `ADJOURNED` |
| Judgment | الحكم | `JUDGMENT` |
| Appeal | الاستئناف | – |
| Cassation | النقض / التمييز | `CASSATION` |
| Evidence | الدليل / البيّنة | `EVIDENCE` |
| Claim / Defence (point argued) | الادعاء / الدفع | `FileClaim.kind` `CLAIM`, `DEFENSE` |
| Testimony | الشهادة | `WitnessStatement` |
| Witness / Expert | الشاهد / الخبير | `Witness.isExpert` |
| Pleading | لائحة / مذكرة | `PLEADING` |
| Power of attorney | وكالة | `POWER_OF_ATTORNEY` |
| Legal notice | إنذار عدلي | `LEGAL_NOTICE` |
| Contract / Agreement | العقد / الاتفاق | `CONTRACT_DRAFT`, `FINAL_CONTRACT` |
| Settlement | التسوية | `SETTLED` |
| Mediation / Arbitration | الوساطة / التحكيم | `MEDIATION`, `ARBITRATION` |
| Lawyer / Senior lawyer | المحامي / المحامي الأول | `LAWYER`, `SENIOR_LAWYER` |
| Office manager | مدير المكتب | `OFFICE_MANAGER` |
| Paralegal | مساعد قانوني | `PARALEGAL` |
| Trainee | محامٍ متدرب | `TRAINEE` |
| Administrative staff | موظف إداري | `ADMIN` |
| External collaborator | متعاون خارجي | `EXTERNAL_COLLABORATOR` |
| Retainer | دفعة مقدمة / أتعاب مقدمة | `RETAINER` |
| Voice note | ملاحظة صوتية | `VoiceNote` |
| Invoice | فاتورة | `Invoice` |
| Time entry | تسجيل وقت | `TimeEntry` |
| Conflict of interest | تعارض المصالح | `ConflictOfInterest` |
| Reminder | تذكير | `SessionReminder` |
| Timeline | السجل الزمني | `CaseTimelineEvent` |
| Client portal | بوابة الموكلين | `client-portal` |
| Litigation | تقاضٍ | `LITIGATION` |
| Criminal matter | قضية جزائية | `CRIMINAL` |
| Third party | طرف ثالث | `THIRD_PARTY` |
| Guarantor | الكفيل | `GUARANTOR` |
| Responsible lawyer | المحامي المسؤول | `RESPONSIBLE_LAWYER` |

Palestinian context: courts include Magistrate (صلح), First Instance (بداية), Appeal (استئناف), Cassation/High Court (النقض/العليا),
Sharia courts (المحاكم الشرعية), Administrative. Common currencies: ILS (₪), JOD, USD.
