/**
 * Pages written from D2L's data, for the parts of a course that are not files: grades, assignment details,
 * quizzes, surveys, checklists, the calendar and the course outline.
 *
 * Each one is a plain HTML page a person can open and an assistant can read. Its revision is a hash of the
 * page, so it is fetched again exactly when something in it changed. Nothing here may depend on when the
 * crawl ran, or every pass would see a change.
 */
import { createHash } from 'node:crypto';
import type { CourseEvent, GradeRow, Topic, TopicKind } from '../types.js';
import { AVENUE_ORIGIN } from './endpoints.js';

type Dict = Record<string, unknown>;

const isRecord = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value);
const dict = (value: unknown): Dict => (isRecord(value) ? value : {});
const list = (value: unknown): Dict[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const idOf = (value: unknown): string => (typeof value === 'number' ? String(value) : text(value));

/** Items of a D2L list: a bare array, or an ObjectListPage's Objects / Items. */
export function objects(raw: unknown): Dict[] {
  return Array.isArray(raw) ? list(raw) : list(dict(raw)['Objects'] ?? dict(raw)['Items']);
}

const escape = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** An instructor's HTML, without what could hide the rest of the page, replace it or run on it. */
const fragment = (html: string): string =>
  html.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<(script|style|title|textarea|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '').replace(/<\/?(?:meta|base|link|html|head|body|plaintext|xmp|noscript)\b[^>]*>/gi, '').trim();

/** D2L's rich text: { Html, Text }, sometimes one level down under Text, with its own "shown to students" switch. */
function rich(value: unknown): string {
  const outer = dict(value);
  if (outer['IsDisplayed'] === false) return '';
  const inner = isRecord(outer['Text']) ? outer['Text'] : outer;
  const html = fragment(text(inner['Html']));
  if (html !== '') return html;
  return text(inner['Text']) === '' ? '' : `<p>${escape(text(inner['Text'])).replace(/\r?\n/g, '<br>')}</p>`;
}

/** Two decimals at most, the way Avenue shows a mark. */
const amount = (value: unknown): string | null => {
  const n = num(value);
  return n === null ? null : String(Math.round((n + Number.EPSILON) * 100) / 100);
};
const outOf = (top: unknown, bottom: unknown): string | null => {
  const a = amount(top);
  const b = amount(bottom);
  return a === null ? null : b === null ? a : `${a} / ${b}`;
};

const DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});
const date = (value: unknown): string => {
  const at = Date.parse(text(value));
  return Number.isFinite(at) ? DATE.format(at) : '';
};

const section = (heading: string, body: string): string => (body === '' ? '' : `<h2>${escape(heading)}</h2>\n${body}\n`);
const facts = (rows: readonly (readonly [string, string | null])[]): string =>
  rows.filter(([, value]) => value !== null && value !== '').map(([name, value]) => `<p><b>${escape(name)}:</b> ${escape(value ?? '')}</p>`).join('\n');
const anchor = (label: string, url: string): string => !/^(https?:\/)?\//i.test(url) ? escape(`${label} ${url}`.trim()) : `<a href="${escape(url)}">${escape(label === '' ? url : label)}</a>`;
const bullets = (items: readonly string[]): string => (items.length === 0 ? '' : `<ul>\n${items.map((item) => `<li>${item}</li>`).join('\n')}\n</ul>`);
/** Cells are HTML already. */
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string =>
  rows.length === 0 ? '' : `<table>\n<tr>${head.map((cell) => `<th>${escape(cell)}</th>`).join('')}</tr>\n${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('\n')}\n</table>`;

export interface RecordSource {
  readonly orgUnitId: string;
  readonly courseName: string;
  readonly origin?: string;
}

interface Draft {
  readonly id: string;
  readonly kind: TopicKind;
  readonly title: string;
  readonly modulePath: readonly string[];
  /** The page on Avenue this was written from. It also keeps two alike pages from being the same file. */
  readonly address: string;
  readonly body: string;
}

const STYLE = 'body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#222;background:#fff}table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:.3rem .6rem;text-align:left;vertical-align:top}';

function page(source: RecordSource, draft: Draft): Topic {
  const origin = source.origin ?? AVENUE_ORIGIN;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; form-action 'none'"><base href="${origin}/"><title>${escape(draft.title)}</title><style>${STYLE}</style></head>
<body>
<h1>${escape(draft.title)}</h1>
<p>${escape(source.courseName)}. ${anchor('Open on Avenue', `${origin}${draft.address}`)}</p>
${draft.body}</body></html>
`;
  return {
    id: draft.id,
    orgUnitId: source.orgUnitId,
    kind: draft.kind,
    title: draft.title,
    modulePath: draft.modulePath,
    downloadUrl: null,
    inlineBody: html,
    revision: createHash('sha256').update(html).digest('hex').slice(0, 16),
    suggestedFileName: `${draft.title}.html`,
  };
}

// ---- Grades ----

const CATEGORY = 9; // GradeObjectType of a category total

/** Every grade item a student can see, with or without a mark yet, in the order the course lists them. */
export function parseGrades(rawItems: unknown, rawValues: unknown, rawCategories: unknown): GradeRow[] {
  const values = new Map(objects(rawValues).map((value) => [idOf(value['GradeObjectIdentifier']), value]));
  const categories = new Map(objects(rawCategories).map((category) => [idOf(category['Id']), category]));
  const row = (id: string, name: string, category: string | null, isTotal: boolean, item: Dict): GradeRow => {
    const value = dict(values.get(id));
    values.delete(id);
    return {
      id, name, category, isTotal,
      grade: text(value['DisplayedGrade']) || null,
      points: outOf(value['PointsNumerator'], value['PointsDenominator']),
      weight: outOf(value['WeightedNumerator'], value['WeightedDenominator']),
      maxPoints: num(item['MaxPoints']),
      itemWeight: num(item['Weight']),
      comment: rich(value['Comments']),
      description: rich(item['Description']),
      updatedAt: text(value['LastModified']) || null,
    };
  };
  const rows: GradeRow[] = [];
  const items = objects(rawItems).filter((item) => item['IsHidden'] !== true && idOf(item['Id']) !== '');
  const inCategory = (id: string): Dict[] => items.filter((item) => idOf(item['CategoryId']) === id);
  for (const [id, category] of categories) {
    const name = text(category['Name']);
    rows.push(row(id, name, null, true, category));
    for (const item of inCategory(id)) rows.push(row(idOf(item['Id']), text(item['Name']), name, false, item));
  }
  for (const item of items) {
    if (!categories.has(idOf(item['CategoryId']))) rows.push(row(idOf(item['Id']), text(item['Name']), null, false, item));
  }
  // A mark whose item is not listed is still a mark.
  for (const [id, value] of [...values]) rows.push(row(id, text(value['GradeObjectName']), null, value['GradeObjectType'] === CATEGORY, {}));
  return rows;
}

export function gradesTopic(source: RecordSource, rows: readonly GradeRow[], final: unknown): Topic | null {
  const finalRow = dict(final);
  const finalMark = text(finalRow['DisplayedGrade']);
  if (rows.length === 0 && finalMark === '') return null;
  const body = [
    finalMark === '' ? '' : facts([['Final grade', `${finalMark}${outOf(finalRow['PointsNumerator'], finalRow['PointsDenominator']) === null ? '' : ` (${outOf(finalRow['PointsNumerator'], finalRow['PointsDenominator'])})`}`]]),
    table(['Item', 'Grade', 'Points', 'Weight achieved', 'Out of', 'Item weight', 'Comments'], rows.map((row) => [
      row.isTotal ? `<b>${escape(row.name)}</b> (category)` : escape(row.name),
      escape(row.grade ?? 'No grade yet'), escape(row.points ?? ''), escape(row.weight ?? ''),
      escape(amount(row.maxPoints) ?? ''), escape(amount(row.itemWeight) ?? ''), row.comment,
    ])),
  ].join('\n');
  return page(source, { id: 'grades', kind: 'grades', title: 'Grades', modulePath: [], address: `/d2l/lms/grades/my_grades/main.d2l?ou=${source.orgUnitId}`, body });
}

// ---- Assignments ----

/** The criteria of one rubric, and the level and comments given when it has been marked. */
function rubricHtml(rubric: Dict, outcomes: readonly Dict[]): string {
  const given = new Map(outcomes.map((outcome) => [idOf(outcome['CriterionId']), outcome]));
  const groups = list(rubric['CriteriaGroups']).map((group) => {
    const levels = list(group['Levels']);
    const rows = list(group['Criteria']).map((criterion) => {
      const outcome = dict(given.get(idOf(criterion['Id'])));
      const cells = list(criterion['Cells']).map((cell, index) => {
        const level = levels.find((item) => idOf(item['Id']) === idOf(cell['LevelId'])) ?? levels[index] ?? {};
        const isGiven = idOf(outcome['LevelId']) !== '' && idOf(outcome['LevelId']) === idOf(level['Id']);
        const points = amount(cell['Points'] ?? level['Points']);
        return `${isGiven ? '<b>Given:</b> ' : ''}${escape(text(level['Name']))}${points === null ? '' : ` (${points})`} ${rich(cell['Description'])}`;
      });
      const score = amount(outcome['Score']);
      return [`<b>${escape(text(criterion['Name']))}</b>${score === null ? '' : ` Score: ${score}`} ${rich(outcome['Feedback'])}`, cells.join('<br>\n')];
    });
    return `${text(group['Name']) === '' ? '' : `<h3>${escape(text(group['Name']))}</h3>\n`}${table(['Criterion', 'Levels'], rows)}`;
  });
  return `${rich(rubric['Description'])}\n${groups.join('\n')}`;
}

export function assignmentTopic(source: RecordSource, folder: Dict, rawSubmissions: unknown, groupId = '0', historyFiles: readonly { name: string; url: string; submittedAt: string | null }[] = []): Topic | null {
  const id = idOf(folder['Id']);
  const name = text(folder['Name']);
  if (id === '' || name === '') return null;
  const { orgUnitId } = source;
  const availability = dict(folder['Availability']);
  const assessment = dict(folder['Assessment']);
  const entries = Array.isArray(rawSubmissions) ? list(rawSubmissions) : [];
  const feedback = entries.map((entry) => dict(entry['Feedback'])).filter((item) => Object.keys(item).length > 0);
  const marked = feedback.flatMap((item) => list(item['RubricAssessments']));
  const submissions = entries.flatMap((entry) => list(entry['Submissions'])).map((submission) =>
    `${escape(date(submission['SubmissionDate']))} ${list(submission['Files']).map((file) => escape(text(file['FileName']))).join(', ')} ${rich(submission['Comment'])}`.trim());
  const body = [
    facts([
      ['Due', date(folder['DueDate'])], ['Opens', date(availability['StartDate'])], ['Closes', date(availability['EndDate'])],
      ['Out of', amount(assessment['ScoreDenominator'])],
    ]),
    section('Instructions', rich(folder['CustomInstructions'])),
    section('Attachments', bullets([
      ...list(folder['Attachments']).map((file) => escape(text(file['FileName']))),
      ...list(folder['LinkAttachments']).map((link) => anchor(text(link['LinkName']), text(link['Href']))),
    ])),
    section('Your submissions', bullets([...submissions, ...historyFiles.map((file) => `${escape(date(file.submittedAt))} ${anchor(file.name, file.url)}`)])),
    ...feedback.map((item) => section('Feedback', [
      facts([['Score', outOf(item['Score'], assessment['ScoreDenominator'])]]),
      rich(item['Feedback']),
      bullets([...list(item['Files']).map((file) => escape(text(file['FileName']))), ...list(item['Links']).map((link) => anchor(text(link['LinkName']), text(link['Href'])))]),
    ].filter((part) => part !== '').join('\n'))),
    ...list(assessment['Rubrics']).map((rubric) => {
      const outcome = marked.filter((item) => idOf(item['RubricId']) === idOf(rubric['RubricId'])).flatMap((item) => list(item['CriteriaOutcome']));
      return section(`Rubric: ${text(rubric['Name'])}`, rubricHtml(rubric, outcome));
    }),
    `<p>${anchor('Submission history on Avenue', historyAddress(orgUnitId, id, groupId))}. ${anchor('Feedback on Avenue (opening it marks it as read)', `/d2l/lms/dropbox/user/folder_user_view_feedback.d2l?db=${id}&grpid=${groupId}&ou=${orgUnitId}`)}.</p>\n`,
  ].join('\n');
  return page(source, { id: `dropbox-${id}`, kind: 'assignment', title: name, modulePath: ['Assignments', name], address: `/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${id}&ou=${orgUnitId}`, body });
}

/** A team's folder answers with an error unless the address names the team. 0 is the student alone. */
export const historyAddress = (orgUnitId: string, folderId: string, groupId = '0'): string => `/d2l/lms/dropbox/user/folders_history.d2l?db=${folderId}&grpid=${groupId}&ou=${orgUnitId}`;
export const foldersPage = (orgUnitId: string): string => `/d2l/lms/dropbox/user/folders_list.d2l?ou=${orgUnitId}&isprv=0`;

/**
 * The student's team in each group set, from the links on the assignments page: no API route gives it to a student.
 * Folders of one group set share the team, so one linked folder is enough for the rest.
 */
export function parseTeams(html: string, rawFolders: unknown): ReadonlyMap<string, string> {
  const setOf = new Map(objects(rawFolders).map((folder) => [idOf(folder['Id']), idOf(folder['GroupTypeId'])]));
  const teams = new Map<string, string>();
  for (const [, folderId = '', groupId = ''] of html.matchAll(/[?&;]db=(\d+)(?:&amp;|&)grpid=([1-9]\d*)/g)) {
    const groupSet = setOf.get(folderId);
    if (groupSet !== undefined && groupSet !== '') teams.set(groupSet, groupId);
  }
  return teams;
}

const unescape = (value: string): string =>
  value.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * Own submissions from the history page. Some folders refuse the submissions route and still show the student
 * this page, which links every submitted file.
 */
export function parseHistoryFiles(html: string, orgUnitId: string, folderId: string, folderName: string, origin: string = AVENUE_ORIGIN): { topic: Topic; submittedAt: string | null }[] {
  const found: { topic: Topic; submittedAt: string | null }[] = [];
  const seen = new Set<string>();
  for (const row of html.split(/<tr\b/i).slice(1)) {
    const when = /\b([A-Z][a-z]{2} \d{1,2}, \d{4} \d{1,2}:\d{2} [AP]M)\b/.exec(row.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' '))?.[1];
    const at = when === undefined ? Number.NaN : Date.parse(when);
    const submittedAt = Number.isFinite(at) ? new Date(at).toISOString() : null;
    for (const match of row.matchAll(/["'](\/d2l\/common\/viewFile\.d2lfile\/Database\/([^/"']+)\/([^/"'?]+)\?[^"']*)["']/g)) {
      const [, path = '', rawId = '', rawName = ''] = match;
      let fileId = rawId;
      let name = rawName;
      try { name = decodeURIComponent(unescape(rawName)); } catch { /* kept as it came */ }
      const plain = Buffer.from(decodeURIComponent(rawId), 'base64').toString('latin1');
      if (/^\d+$/.test(plain)) fileId = plain;
      if (seen.has(fileId)) continue;
      seen.add(fileId);
      found.push({
        submittedAt,
        topic: {
          id: `dropbox-${folderId}-submission-${fileId}`, orgUnitId, kind: 'assignment-submission', title: name, modulePath: ['Assignments', folderName],
          downloadUrl: `${origin}${unescape(path)}`, inlineBody: null, revision: submittedAt, suggestedFileName: name,
        },
      });
    }
  }
  return found;
}

// ---- Quizzes, surveys, checklists ----

export function quizTopics(source: RecordSource, raw: unknown): Topic[] {
  const { orgUnitId } = source;
  return objects(raw).filter((quiz) => idOf(quiz['QuizId']) !== '' && text(quiz['Name']) !== '').map((quiz) => {
    const id = idOf(quiz['QuizId']);
    const attempts = dict(quiz['AttemptsAllowed']);
    const limit = dict(quiz['SubmissionTimeLimit']);
    return page(source, {
      id: `quiz-${id}`, kind: 'quiz', title: text(quiz['Name']), modulePath: ['Quizzes'], address: `/d2l/lms/quizzing/user/quiz_summary.d2l?ou=${orgUnitId}&qi=${id}`,
      body: [
        facts([
          ['Due', date(quiz['DueDate'])], ['Opens', date(quiz['StartDate'])], ['Closes', date(quiz['EndDate'])],
          ['Attempts allowed', attempts['IsUnlimited'] === true ? 'Unlimited' : amount(attempts['NumberOfAttemptsAllowed'])],
          ['Time limit', num(limit['TimeLimitValue']) === null ? null : `${amount(limit['TimeLimitValue'])} minutes${limit['IsEnforced'] === true ? '' : ' (suggested, not enforced)'}`],
        ]),
        section('Description', rich(quiz['Description'])), section('Instructions', rich(quiz['Instructions'])), rich(quiz['Header']), rich(quiz['Footer']),
        `<p>${anchor('Your attempts on Avenue', `/d2l/lms/quizzing/user/quiz_submissions.d2l?ou=${orgUnitId}&qi=${id}`)}</p>\n`,
      ].join('\n'),
    });
  });
}

export function surveyTopics(source: RecordSource, raw: unknown): Topic[] {
  return objects(raw).filter((survey) => idOf(survey['SurveyId']) !== '' && text(survey['Name']) !== '').map((survey) => page(source, {
    id: `survey-${idOf(survey['SurveyId'])}`, kind: 'survey', title: text(survey['Name']), modulePath: ['Surveys'], address: `/d2l/lms/survey/user/surveys_list.d2l?ou=${source.orgUnitId}`,
    body: [
      facts([['Opens', date(survey['StartDate'])], ['Closes', date(survey['EndDate'])]]),
      section('Description', rich(survey['Description'])), section('Message after submitting', rich(survey['Submission'])), rich(survey['Footer']),
    ].join('\n'),
  }));
}

export function checklistTopic(source: RecordSource, checklist: Dict, rawItems: unknown): Topic | null {
  const id = idOf(checklist['ChecklistId']);
  const name = text(checklist['Name']);
  if (id === '' || name === '') return null;
  return page(source, {
    id: `checklist-${id}`, kind: 'checklist', title: name, modulePath: ['Checklists'], address: `/d2l/lms/checklist/checklists.d2l?ou=${source.orgUnitId}`,
    body: [
      rich(checklist['Description']),
      bullets(objects(rawItems).map((item) => `${escape(text(item['Name']))}${date(item['DueDate']) === '' ? '' : ` (due ${escape(date(item['DueDate']))})`} ${rich(item['Description'])}`)),
    ].join('\n'),
  });
}

// ---- Calendar ----

/** Everything on one course's calendar, lectures and workshops included, soonest first. */
export function parseEvents(raw: unknown, orgUnitId: string): CourseEvent[] {
  return objects(raw)
    // Asked for one course, D2L can still mix in another.
    .filter((event) => idOf(event['CalendarEventId']) !== '' && text(event['StartDateTime'] ?? event['StartDay']) !== '' && ['', orgUnitId].includes(idOf(event['OrgUnitId'])))
    .map((event) => ({
      id: idOf(event['CalendarEventId']), orgUnitId, title: text(event['Title']),
      startsAt: text(event['StartDateTime'] ?? event['StartDay']), endsAt: text(event['EndDateTime'] ?? event['EndDay']) || null,
      isAllDay: event['IsAllDayEvent'] === true, location: text(event['LocationName']), description: typeof event['Description'] === 'string' ? fragment(event['Description']) : rich(event['Description']),
      url: text(dict(event['AssociatedEntity'])['Link']) || text(event['CalendarEventViewUrl']),
    }))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
}

export function calendarTopic(source: RecordSource, events: readonly CourseEvent[]): Topic | null {
  if (events.length === 0) return null;
  return page(source, {
    id: 'calendar', kind: 'calendar', title: 'Calendar', modulePath: [], address: `/d2l/le/calendar/${source.orgUnitId}`,
    body: `${table(['Starts', 'Ends', 'Event', 'Where', 'Details'], events.map((event) => [
      escape(event.isAllDay ? `${date(event.startsAt).replace(/,? \d{2}:\d{2}$/, '')} (all day)` : date(event.startsAt)), escape(event.isAllDay ? '' : date(event.endsAt)),
      event.url === '' ? escape(event.title) : anchor(event.title, event.url), escape(event.location), event.description,
    ]))}\n`,
  });
}

// ---- Course outline ----

/** The course's introduction, the text on each module, and everything the content tab lists, whatever its type. */
export function overviewTopic(source: RecordSource, rawOverview: unknown, rawToc: unknown): Topic | null {
  const { orgUnitId } = source;
  const overview = dict(rawOverview);
  const intro = rich(overview['Description']);
  const outline = (modules: readonly Dict[]): string => bullets(modules.filter((module) => module['IsHidden'] !== true).map((module) => {
    const topics = list(module['Topics']).filter((topic) => topic['IsHidden'] !== true);
    const due = (item: Dict): string => (date(item['DueDate'] ?? item['EndDateTime']) === '' ? '' : ` (${item['DueDate'] ? 'due' : 'closes'} ${escape(date(item['DueDate'] ?? item['EndDateTime']))})`);
    return `<b>${escape(text(module['Title']))}</b>${due(module)}${rich(module['Description'])}${bullets(topics.map((topic) =>
      `${anchor(text(topic['Title']), `/d2l/le/lessons/${orgUnitId}/topics/${idOf(topic['TopicId'] ?? topic['Id'])}`)}${due(topic)}${rich(topic['Description'])}`))}${outline(list(module['Modules']))}`;
  }));
  const contents = outline(list(dict(rawToc)['Modules']));
  if (intro === '' && contents === '' && overview['HasAttachment'] !== true) return null;
  return page(source, {
    id: 'overview', kind: 'overview', title: 'Course overview', modulePath: [], address: `/d2l/le/lessons/${orgUnitId}`,
    body: [
      section('Introduction', `${intro}${overview['HasAttachment'] === true ? `<p>${anchor('Attached file', `/d2l/api/le/1.99/${orgUnitId}/overview/attachment`)}</p>` : ''}`),
      section('Contents', contents),
    ].join('\n'),
  });
}

// ---- Discussions ----

export function discussionTopic(source: RecordSource, forum: Dict, topic: Dict): Topic | null {
  const forumId = idOf(forum['ForumId'] ?? forum['Id']);
  const id = idOf(topic['TopicId'] ?? topic['Id']);
  const name = text(topic['Name']) || text(topic['Title']);
  const body = [section('About this forum', rich(forum['Description'])), section('About this topic', rich(topic['Description']))].join('');
  if (id === '' || name === '' || body === '') return null;
  return page(source, {
    id: `topic-${id}`, kind: 'discussion', title: `About ${name}`, modulePath: ['Discussions', text(forum['Name']), name],
    address: `/d2l/le/${source.orgUnitId}/discussions/topics/${id}/View?forumId=${forumId}`, body: `${body}\n`,
  });
}
