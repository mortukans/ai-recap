/**
 * Demo data for the automated screenshot build (web only — apps/mobile/scripts/screens). Runs only when
 * the web build is started in screenshot mode (EXPO_PUBLIC_SCREENSHOT_MODE=1); the web database is
 * in-memory, so this runs on every page load and the data is identical each time (dates are relative
 * to "now"). All people, companies and conversations are fictional.
 */
import type { GeneratedArtifact, Recap, RecapDocument, TranscriptSegment } from '@ai-recap/core';
import { RECAP_PROMPT_VERSION, presetContextId } from '@ai-recap/prompts';

import {
  type CalendarEvent,
  artifactsRepo,
  calendarRepo,
  chatRepo,
  chunksRepo,
  contextsRepo,
  recapSpeakersRepo,
  recapsRepo,
  segmentsRepo,
  speakerProfilesRepo,
  usageRepo,
} from '../db';
import { setDoneTasks } from '../lib/prefs';

const DAY = 86_400_000;

/** Local time `daysFromNow` days away at hh:mm (negative = past). */
function at(daysFromNow: number, hh: number, mm = 0): number {
  const d = new Date(Date.now() + daysFromNow * DAY);
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
}
const iso = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const midnight = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

type Line = [seconds: number, speaker: string | null, text: string, lang?: string];

interface DemoRecap {
  id: string;
  title: string;
  startedAt: number;
  durationSeconds: number;
  contextId: string;
  languages: string[];
  speakers: Record<string, string>; // diarized label → display name
  lines: Line[];
  doc: RecapDocument;
  /** An earlier recap version (shows version chips + Compare). */
  previousDoc?: RecapDocument;
  events?: (Omit<CalendarEvent, 'id' | 'recapId' | 'createdAt' | 'status' | 'inApp' | 'iosEventId' | 'confidence' | 'sourceText'> & Partial<Pick<CalendarEvent, 'status' | 'inApp' | 'confidence' | 'sourceText'>>)[];
  chat?: { role: 'user' | 'assistant'; content: string; citations?: number[] }[];
  doneTasks?: number[];
}

const S1 = 'Speaker 1';
const S2 = 'Speaker 2';
const S3 = 'Speaker 3';

function demoRecaps(): DemoRecap[] {
  const friday = (() => {
    const d = new Date();
    const add = ((5 - d.getDay() + 7) % 7) || 7; // next Friday (never today)
    return at(add, 14, 0);
  })();
  const designFreeze = at(10, 0);
  const launch = at(24, 0);
  const followUp = at(3, 11, 0);

  return [
    {
      id: 'demo-q4',
      title: 'Produkta komandas Q4 ceļveža pārskats',
      startedAt: at(0, 10, 0),
      durationSeconds: 2052,
      contextId: 'demo-ctx-product',
      languages: ['lv', 'en'],
      speakers: { [S1]: 'Laura', [S2]: 'Edgars', [S3]: 'Ilze' },
      lines: [
        [4, S1, 'Labrīt visiem! Šodien ejam cauri Q4 ceļvedim un izlemjam, ko tiešām paspējam līdz gada beigām.'],
        [19, S2, 'Pirms sākam — PIM sinhronizācija joprojām ir lielākais risks. Bez tās jaunais katalogs nestrādās.'],
        [41, S3, 'Piekrītu. Klienti jau prasa, kad varēs rediģēt produktu aprakstus vienuviet.'],
        [63, S1, 'Labi, tad PIM sinhronizāciju liekam kā pirmo prioritāti. Edgar, cik laika tev vajag?'],
        [78, S2, 'Ja dizains būs gatavs, divas nedēļas izstrādei un nedēļa testēšanai.'],
        [102, S3, 'Dizainu varu iesaldēt nākamā mēneša sākumā. Tad vairs nemainām plūsmu.'],
        [131, S1, 'Lieliski. Otrs punkts — mobilās lietotnes paziņojumi. Vai paspējam to šajā ceturksnī?'],
        [149, S2, "Honestly, I'd move notifications to Q1. We don't have capacity for both."],
        [168, S1, 'Jā, piekrītu. Paziņojumus pārceļam uz Q1, bet sagatavojam prasības jau tagad.'],
        [196, S3, 'Es uzrakstīšu prasību dokumentu līdz nākamajai piektdienai.'],
        [224, S1, 'Trešais — izlaišanas datums. Mērķis bija mēneša beigas. Vai tas vēl ir reāli?'],
        [247, S2, 'Ja dizaina iesaldēšana notiek laikā, tad jā. Bet testēšanai vajag vismaz piecas darba dienas.'],
        [271, S3, 'Varam izlaišanu sadalīt: vispirms iekšējiem lietotājiem, pēc nedēļas visiem.'],
        [296, S1, 'Tas man patīk. Pakāpeniska izlaišana — vispirms komandai, tad klientiem.'],
        [322, S2, 'Vēl jautājums par budžetu analītikas rīkam. Vai mums tas vispār vajadzīgs šogad?'],
        [345, S1, 'To vēl neizlemsim. Laura pārrunās ar finansēm un atgriezīsimies pie tā.'],
        [371, S3, 'Un sanāksmi ar Ziemeļblāzmu par jauno katalogu liekam piektdien pulksten divos?'],
        [389, S1, 'Jā, piektdien 14:00. Es nosūtīšu ielūgumu.'],
        [1204, S2, 'Atgriežoties pie PIM — API limiti ir vēl viens risks, kas jāpārbauda.'],
        [1228, S1, 'Labi, Edgar, pārbaudi API limitus līdz dizaina iesaldēšanai.'],
        [1986, S1, 'Kopsavilkumā: PIM pirmā prioritāte, paziņojumi uz Q1, izlaišana pakāpeniski. Paldies visiem!'],
      ],
      doc: {
        title: 'Produkta komandas Q4 ceļveža pārskats',
        summary:
          'Komanda pārskatīja Q4 ceļvedi un vienojās, ka PIM sinhronizācija ir pirmā prioritāte. Mobilās lietotnes paziņojumi pārcelti uz Q1, un jaunā kataloga izlaišana notiks pakāpeniski — vispirms iekšējiem lietotājiem, pēc nedēļas visiem klientiem.',
        decisions: [
          { text: 'PIM sinhronizācija ir Q4 pirmā prioritāte.', timestampRefs: [63] },
          { text: 'Mobilās lietotnes paziņojumi pārcelti uz Q1; prasības sagatavo jau tagad.', timestampRefs: [168] },
          { text: 'Izlaišana notiks pakāpeniski: vispirms komandai, pēc nedēļas klientiem.', timestampRefs: [296] },
        ],
        actionItems: [
          { owner: 'Ilze', task: 'Iesaldēt kataloga dizainu', deadline: iso(designFreeze), timestampRefs: [102] },
          { owner: 'Ilze', task: 'Uzrakstīt paziņojumu prasību dokumentu', deadline: iso(friday), timestampRefs: [196] },
          { owner: 'Edgars', task: 'Pārbaudīt PIM API limitus', deadline: iso(designFreeze), timestampRefs: [1228] },
          { owner: 'Laura', task: 'Pārrunāt analītikas rīka budžetu ar finansēm', deadline: null, timestampRefs: [345] },
        ],
        importantDates: [
          { text: 'Sanāksme ar Ziemeļblāzmu par jauno katalogu', date: iso(friday), timestampRefs: [389] },
          { text: 'Kataloga dizaina iesaldēšana', date: iso(designFreeze), timestampRefs: [102] },
          { text: 'Iekšējā izlaišana', date: iso(launch), timestampRefs: [296] },
        ],
        openQuestions: ['Vai analītikas rīkam šogad būs budžets?', 'Vai PIM API limiti ļaus sinhronizēt visu katalogu?'],
        topics: ['Q4 ceļvedis', 'PIM sinhronizācija', 'Izlaišanas plāns', 'Budžets'],
      },
      previousDoc: {
        title: 'Q4 ceļveža pārskats',
        summary: 'Komanda apsprieda Q4 prioritātes: PIM sinhronizāciju, paziņojumus un izlaišanas datumu.',
        decisions: [{ text: 'PIM sinhronizācija ir pirmā prioritāte.', timestampRefs: [63] }],
        actionItems: [{ owner: 'Ilze', task: 'Iesaldēt dizainu', deadline: iso(designFreeze), timestampRefs: [102] }],
        importantDates: [],
        openQuestions: [],
        topics: ['Q4', 'PIM'],
      },
      events: [
        { title: 'Sanāksme ar Ziemeļblāzmu par jauno katalogu', startAt: friday, allDay: false, type: 'event', note: 'Laura nosūtīs ielūgumu.', timestampRef: 389, reminderMinutes: 10 },
        { title: 'Kataloga dizaina iesaldēšana', startAt: midnight(designFreeze), allDay: true, type: 'deadline', note: '', timestampRef: 102, reminderMinutes: null },
        { title: 'Iekšējā izlaišana', startAt: midnight(launch), allDay: true, type: 'event', note: 'Pēc nedēļas — visiem klientiem.', timestampRef: 296, reminderMinutes: null, status: 'suggested', inApp: false },
        { title: 'Budžeta pieprasījums finansēm', startAt: midnight(at(7, 0)), allDay: true, type: 'deadline', note: 'Laura sagatavos analītikas rīka budžetu un nosūtīs finansēm.', timestampRef: 742, reminderMinutes: null, status: 'suggested', inApp: false },
        { title: 'Retrospektīva ar komandu', startAt: at(9, 14), allDay: false, type: 'event', note: '', timestampRef: 812, reminderMinutes: 10, status: 'suggested', inApp: false },
        { title: 'Mobilās lietotnes palaišana', startAt: 0, allDay: true, type: 'event', note: '', timestampRef: 655, reminderMinutes: null, status: 'suggested', inApp: false, confidence: 'vague', sourceText: 'Q1 sākumā' },
      ],
      chat: [
        { role: 'user', content: 'Kas tika nolemts par izlaišanas datumu?' },
        {
          role: 'assistant',
          content:
            'Izlaišana notiks pakāpeniski: vispirms iekšējiem lietotājiem, pēc nedēļas visiem klientiem. Tas ir reāli, ja dizaina iesaldēšana notiek laikā — testēšanai vajag vismaz piecas darba dienas.',
          citations: [247, 296],
        },
      ],
      doneTasks: [0],
    },
    {
      id: 'demo-sales',
      title: 'Zvans ar SIA Ziemeļblāzma: piedāvājuma precizēšana',
      startedAt: at(-1, 15, 30),
      durationSeconds: 1120,
      contextId: presetContextId('salesCall'),
      languages: ['lv'],
      speakers: { [S1]: 'Laura', [S2]: 'Jānis (Ziemeļblāzma)' },
      lines: [
        [3, S1, 'Paldies, ka atradāt laiku! Vēlējos precizēt piedāvājumu, ko nosūtījām pagājušajā nedēļā.'],
        [21, S2, 'Jā, mēs to izskatījām. Cena ir pieņemama, bet ieviešanas termiņš mums šķiet pārāk garš.'],
        [48, S1, 'Saprotu. Ja sākam ar vienu noliktavu, pirmo versiju varam palaist sešās nedēļās.'],
        [77, S2, 'Tas izklausās labāk. Un kā ar apmācību mūsu komandai?'],
        [96, S1, 'Divas apmācību sesijas ir iekļautas cenā. Papildu sesijas pēc vajadzības.'],
        [130, S2, 'Labi. Nosūtiet, lūdzu, atjauninātu piedāvājumu, un ceturtdien to apspriedīsim ar valdi.'],
        [151, S1, 'Noteikti. Atjaunināto piedāvājumu nosūtīšu rīt līdz pusdienlaikam.'],
      ],
      doc: {
        title: 'Zvans ar SIA Ziemeļblāzma: piedāvājuma precizēšana',
        summary:
          'Klientam cena ir pieņemama, bet ieviešanas termiņš par garu. Piedāvāts sākt ar vienu noliktavu un pirmo versiju palaist sešās nedēļās; divas apmācību sesijas iekļautas cenā. Klients apspriedīs atjaunināto piedāvājumu ar valdi.',
        decisions: [{ text: 'Ieviešanu sākt ar vienu noliktavu (6 nedēļas līdz pirmajai versijai).', timestampRefs: [48] }],
        actionItems: [
          { owner: 'Laura', task: 'Nosūtīt atjauninātu piedāvājumu', deadline: iso(at(1, 12)), timestampRefs: [151] },
          { owner: 'Jānis', task: 'Apspriest piedāvājumu ar valdi', deadline: iso(followUp), timestampRefs: [130] },
        ],
        importantDates: [{ text: 'Klienta valdes sēde par piedāvājumu', date: iso(followUp), timestampRefs: [130] }],
        openQuestions: ['Vai klients vēlēsies papildu apmācību sesijas?'],
        topics: ['Piedāvājums', 'Ieviešanas termiņš', 'Apmācības'],
      },
      events: [
        { title: 'Ziemeļblāzmas valde apspriež piedāvājumu', startAt: followUp, allDay: false, type: 'event', note: '', timestampRef: 130, reminderMinutes: 60 },
        { title: 'Nosūtīt atjauninātu piedāvājumu', startAt: midnight(at(1, 0)), allDay: true, type: 'deadline', note: 'Līdz pusdienlaikam.', timestampRef: 151, reminderMinutes: null },
      ],
    },
    {
      id: 'demo-lecture',
      title: 'Lekcija: datu vizualizācijas pamati',
      startedAt: at(-2, 9, 0),
      durationSeconds: 3120,
      contextId: presetContextId('lecture'),
      languages: ['lv', 'en'],
      speakers: { [S1]: 'Lektore' },
      lines: [
        [5, S1, 'Šodien runāsim par to, kā izvēlēties pareizo diagrammu konkrētam jautājumam.'],
        [64, S1, 'Pirmais likums: vispirms jautājums, tad diagramma. Ko lasītājam jāsaprot piecās sekundēs?'],
        [188, S1, 'Laika rindām — līniju diagramma. Salīdzinājumam starp kategorijām — joslu diagramma.'],
        [402, S1, "Pīrāga diagrammas izmantojiet reti — cilvēkiem ir grūti salīdzināt leņķus. As Tufte says, maximize the data-ink ratio."],
        [1540, S1, 'Krāsas: viena akcenta krāsa svarīgākajam, pārējais pelēkos toņos.'],
        [3010, S1, 'Mājasdarbs: pārveidojiet vienu savu atskaites diagrammu pēc šiem principiem.'],
      ],
      doc: {
        title: 'Lekcija: datu vizualizācijas pamati',
        summary:
          'Lekcija par diagrammu izvēli: vispirms jāformulē jautājums, tad jāizvēlas diagramma. Laika rindām der līniju diagramma, kategoriju salīdzinājumam — joslu diagramma; pīrāga diagrammas jālieto reti. Krāsām — viens akcents svarīgākajam.',
        decisions: [],
        actionItems: [{ owner: null, task: 'Pārveidot vienu atskaites diagrammu pēc lekcijas principiem', deadline: null, timestampRefs: [3010] }],
        importantDates: [],
        openQuestions: [],
        topics: ['Diagrammu izvēle', 'Krāsas', 'Data-ink ratio'],
      },
    },
    {
      id: 'demo-interview',
      title: 'Intervija ar UX dizaineres kandidāti',
      startedAt: at(-4, 13, 0),
      durationSeconds: 2460,
      contextId: presetContextId('interview'),
      languages: ['lv'],
      speakers: { [S1]: 'Ilze', [S2]: 'Kandidāte' },
      lines: [
        [6, S1, 'Pastāstiet, lūdzu, par projektu, ar kuru jūs visvairāk lepojaties.'],
        [22, S2, 'Pārveidoju bankas lietotnes maksājumu plūsmu — kļūdu skaits samazinājās par trešdaļu.'],
        [140, S1, 'Kā jūs strādājat ar izstrādātājiem, kad dizains nav tehniski iespējams?'],
        [158, S2, 'Mēģinu iesaistīt izstrādātājus jau skiču posmā, lai ierobežojumus redzam laikus.'],
        [2380, S1, 'Paldies! Atbildi sniegsim nākamnedēļ.'],
      ],
      doc: {
        title: 'Intervija ar UX dizaineres kandidāti',
        summary:
          'Kandidātei ir pieredze maksājumu plūsmu pārveidē (kļūdu skaits −33%). Sadarbībā ar izstrādātājiem viņa tos iesaista jau skiču posmā. Atbilde kandidātei — nākamnedēļ.',
        decisions: [],
        actionItems: [{ owner: 'Ilze', task: 'Sniegt atbildi kandidātei', deadline: iso(at(5, 0)), timestampRefs: [2380] }],
        importantDates: [],
        openQuestions: ['Vai kandidāte var sākt nākamā mēneša sākumā?'],
        topics: ['Pieredze', 'Sadarbība ar izstrādātājiem'],
      },
    },
    {
      id: 'demo-note',
      title: 'Idejas nākamajam sprintam',
      startedAt: at(-6, 19, 20),
      durationSeconds: 185,
      contextId: presetContextId('personalVoiceNote'),
      languages: ['lv'],
      speakers: { [S1]: 'Es' },
      lines: [
        [2, S1, 'Ātra piezīme: nākamajā sprintā vajag uzlabot meklēšanu un pievienot tumšo režīmu atskaitēm.'],
        [61, S1, 'Un neaizmirst atjaunināt dokumentāciju par API.'],
      ],
      doc: {
        title: 'Idejas nākamajam sprintam',
        summary: 'Idejas nākamajam sprintam: uzlabot meklēšanu, pievienot tumšo režīmu atskaitēm un atjaunināt API dokumentāciju.',
        decisions: [],
        actionItems: [
          { owner: null, task: 'Uzlabot meklēšanu', deadline: null, timestampRefs: [2] },
          { owner: null, task: 'Atjaunināt API dokumentāciju', deadline: null, timestampRefs: [61] },
        ],
        importantDates: [],
        openQuestions: [],
        topics: ['Sprints', 'Meklēšana'],
      },
    },
    {
      id: 'demo-sync',
      title: 'Iknedēļas komandas sinhronizācija',
      startedAt: at(-8, 10, 0),
      durationSeconds: 1630,
      contextId: presetContextId('workMeeting'),
      languages: ['lv'],
      speakers: { [S1]: 'Laura', [S2]: 'Edgars' },
      lines: [
        [4, S1, 'Īsi par šo nedēļu — kas ir izdarīts un kas bloķē?'],
        [30, S2, 'Testa vide atkal darbojas. Bloķē tikai piekļuve klienta datiem.'],
      ],
      doc: {
        title: 'Iknedēļas komandas sinhronizācija',
        summary: 'Testa vide atjaunota. Vienīgais bloķētājs — piekļuve klienta datiem, ko Laura risinās ar klientu.',
        decisions: [],
        actionItems: [{ owner: 'Laura', task: 'Nokārtot piekļuvi klienta datiem', deadline: null, timestampRefs: [30] }],
        importantDates: [],
        openQuestions: [],
        topics: ['Statuss', 'Bloķētāji'],
      },
    },
  ];
}

export async function seedDemoData(): Promise<void> {
  if (process.env.EXPO_PUBLIC_SCREENSHOT_MODE !== '1') return;
  // Empty-state screenshots: the capture script sets this flag before the app loads.
  if (globalThis.localStorage?.getItem('airecap.demo.empty') === '1') return;
  if (await recapsRepo.getRecap('demo-q4')) return; // already seeded this page load

  const now = Date.now();
  await contextsRepo.upsertContext({
    id: 'demo-ctx-product',
    name: 'Produkta komanda',
    summary: 'Iknedēļas produkta un izstrādes sanāksmes.',
    vocabulary: ['PIM = produktu informācijas pārvaldība', 'Q4 = ceturtais ceturksnis', 'Ziemeļblāzma — klients'],
    instructions: 'Izceliet lēmumus un atbildīgos. Termiņus norādiet kā datumus.',
    isBuiltIn: false,
    createdAt: now - 20 * DAY,
    updatedAt: now - 20 * DAY,
  });
  for (const [id, displayName] of [['demo-person-laura', 'Laura'], ['demo-person-edgars', 'Edgars']] as const) {
    await speakerProfilesRepo.upsertProfile({ id, displayName, voiceReferenceMetadata: null, createdAt: now, updatedAt: now } as never);
  }

  for (const r of demoRecaps()) {
    const recap: Recap = {
      id: r.id,
      title: r.title,
      startedAt: r.startedAt,
      endedAt: r.startedAt + r.durationSeconds * 1000,
      durationSeconds: r.durationSeconds,
      detectedLanguages: r.languages,
      status: 'ready',
      presetId: null,
      contextId: r.contextId,
      createdAt: r.startedAt,
      updatedAt: r.startedAt,
    };
    await recapsRepo.createRecap(recap);
    await calendarRepo.markScanned(r.id, now); // already scanned → no date-extraction AI calls

    // One 60 s fragment row per minute: the player card renders (its waveform is drawn from the id).
    for (let i = 0; i * 60 < r.durationSeconds; i++) {
      await chunksRepo.addChunk({
        id: `${r.id}-chunk-${i + 1}`,
        recapId: r.id,
        index: i + 1,
        relativePath: `chunks/chunk_${String(i + 1).padStart(4, '0')}.m4a`,
        startOffset: i * 60,
        duration: Math.min(60, r.durationSeconds - i * 60),
        byteSize: 480_000,
        uploadStatus: 'local',
      });
    }

    const segments: TranscriptSegment[] = r.lines.map(([start, speaker, text, lang], i) => ({
      id: `${r.id}-seg-${i}`,
      recapId: r.id,
      startTime: start,
      endTime: r.lines[i + 1]?.[0] ?? Math.min(r.durationSeconds, start + 20),
      speakerLabel: speaker,
      language: lang ?? (/[āēīūčģķļņšž]/i.test(text) ? 'lv' : 'en'),
      text,
    }));
    await segmentsRepo.replaceSegments(r.id, segments);

    const labels = Object.keys(r.speakers);
    await recapSpeakersRepo.ensureForLabels(r.id, labels);
    for (const s of await recapSpeakersRepo.listByRecap(r.id)) {
      const name = r.speakers[s.diarizedLabel];
      if (name) await recapSpeakersRepo.update(s.id, { customDisplayName: name });
    }

    const artifact = (doc: RecapDocument, createdAt: number, n: number): GeneratedArtifact => ({
      id: `${r.id}-artifact-${n}`,
      recapId: r.id,
      type: 'summary',
      model: 'google/gemini-2.5-flash-lite',
      promptVersion: RECAP_PROMPT_VERSION,
      contextVersion: r.contextId,
      content: JSON.stringify(doc),
      createdAt,
    });
    const doneAt = r.startedAt + r.durationSeconds * 1000 + 60_000;
    if (r.previousDoc) await artifactsRepo.addArtifact(artifact(r.previousDoc, doneAt, 1));
    await artifactsRepo.addArtifact(artifact(r.doc, doneAt + (r.previousDoc ? 3_600_000 : 0), 2));

    if (r.events) {
      await calendarRepo.replaceEventsForRecap(
        r.id,
        r.events.map((e, i) => ({ status: 'added' as const, inApp: true, iosEventId: null, confidence: 'exact' as const, sourceText: '', ...e, id: `${r.id}-event-${i}`, recapId: r.id, createdAt: doneAt })),
      );
    }
    for (const [i, m] of (r.chat ?? []).entries()) {
      await chatRepo.addMessage({ id: `${r.id}-chat-${i}`, recapId: r.id, role: m.role, content: m.content, citations: m.citations ?? null, createdAt: doneAt + (i + 1) * 60_000 });
    }
    if (r.doneTasks) await setDoneTasks(r.id, r.doneTasks);

    await usageRepo.addUsage({
      id: `${r.id}-usage`,
      recapId: r.id,
      recordingSeconds: r.durationSeconds,
      transcriptionSeconds: r.durationSeconds,
      inputTokens: 0,
      outputTokens: 0,
      model: '',
      provider: 'transcription',
      estimatedCostMicros: 0,
      occurredAt: r.startedAt,
      syncedToBackend: true,
    });
  }
}
