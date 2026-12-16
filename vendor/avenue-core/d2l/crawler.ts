/**
 * Walks one course into a flat list of topics.
 *
 * Shaped by two recon findings. `content/root/` returns depth-1 stubs only, so
 * the content walk is genuinely recursive and costs one request per module. And
 * a capability can be switched off per course, so an unavailable section is
 * skipped and the rest of the course still syncs.
 */

import type { Course, CourseEvent, CrawlOutcome, Deadline, GradeRow, Settings, Topic } from '../types.js';
import type { D2LClient } from './client.js';
import { UNAVAILABLE } from './client.js';
import { AVENUE_ORIGIN, type Capability, type UrlParams } from './endpoints.js';
import { SkipLedger } from './ledger.js';
import {
  assignmentTopic,
  calendarTopic,
  foldersPage,
  parseTeams,
  checklistTopic,
  discussionTopic,
  gradesTopic,
  historyAddress,
  objects,
  overviewTopic,
  parseEvents,
  parseGrades,
  parseHistoryFiles,
  quizTopics,
  surveyTopics,
  type RecordSource,
} from './records.js';
import {
  parseAnnouncements,
  parseAssignmentFolders,
  parseCalendarDeadlines,
  ignoredCalendarTitles,
  parseQuizDeadlines,
  parseRootModules,
  parseCourses,
  parseDiscussionTopics,
  parseForums,
  parsePosts,
  parseStructure,
  parseSubmissions,
  latestSubmissionDate,
  UNDATED_SUBMISSION,
  toContentTopic,
  type AssignmentFolder,
  type StructureItem,
} from './wire.js';

/** Depth limit. A cycle in D2L's module graph would otherwise crawl forever. */
const MAX_MODULE_DEPTH = 12;

export interface CrawlerOptions {
  readonly origin?: string;
  readonly kinds?: Settings['kinds'];
}

export class D2LCrawler {
  readonly #client: D2LClient;
  readonly #origin: string | undefined;
  readonly #kinds: Settings['kinds'] | undefined;

  constructor(client: D2LClient, options: CrawlerOptions = {}) {
    this.#client = client;
    this.#origin = options.origin;
    this.#kinds = options.kinds;
  }

  #wants(kind: Topic['kind']): boolean {
    return this.#kinds === undefined || this.#kinds[kind];
  }

  async listCourses(): Promise<readonly Course[]> {
    const pages = await this.#client.fetchAllPages('enrollments');
    const ledger = new SkipLedger();
    return pages.flatMap((page) => parseCourses(page, ledger));
  }

  /**
   * The full result of one course's crawl: what it found AND what it could not
   * reach. The second half used to be discarded, which made an unreadable
   * course indistinguishable from an empty one.
   */
  async crawlCourse(course: Course): Promise<CrawlOutcome> {
    const orgUnitId = course.orgUnitId;
    const ledger = new SkipLedger();
    const topics: Topic[] = [];
    await this.#crawlContent(orgUnitId, ledger, topics);
    await this.#guard(ledger, 'announcements', async () => { topics.push(...(await this.#crawlAnnouncements(orgUnitId, ledger))); });
    const deadlines: Deadline[] = [];
    const ignored: string[] = [];
    await this.#guard(ledger, 'assignments', async () => { await this.#crawlAssignments(course, ledger, deadlines, ignored, topics); });
    await this.#guard(ledger, 'due dates', async () => { deadlines.push(...(await this.#crawlDueDates(orgUnitId, ledger, ignored))); });
    await this.#guard(ledger, 'discussions', async () => { await this.#crawlDiscussions(course, ledger, topics); });
    topics.push(...(await this.#crawlRecords(course, ledger)));
    return {
      topics: topics.filter((topic) => this.#wants(topic.kind)),
      skips: ledger.entries,
      deadlines: deadlines.map((item) => this.#withUrl(item)),
      ignored,
    };
  }

  /**
   * Only what deadlines need: assignment folders with own submissions, quizzes and the
   * course calendar. No content tree, no announcements, no discussions, no downloads.
   */
  async crawlDeadlines(course: Course): Promise<CrawlOutcome> {
    const orgUnitId = course.orgUnitId;
    const ledger = new SkipLedger();
    const deadlines: Deadline[] = [];
    const ignored: string[] = [];
    // The caller must name what the ledger holds: a list of deadlines with a hole in it would read as "nothing due".
    await this.#guard(ledger, 'assignments', () => this.#crawlAssignments(course, ledger, deadlines, ignored, null));
    await this.#guard(ledger, 'due dates', async () => { deadlines.push(...(await this.#crawlDueDates(orgUnitId, ledger, ignored))); });
    return { topics: [], skips: ledger.entries, deadlines: deadlines.map((item) => this.#withUrl(item)), ignored };
  }

  /** One part of a course. Avenue failing on it is noted and costs only that part; what was found before stays. */
  async #guard(ledger: SkipLedger, detail: string, read: () => Promise<void>): Promise<void> {
    try {
      await read();
    } catch (error) {
      if (!(error instanceof Error) || !/failed with (429|5\d\d)/.test(error.message)) throw error;
      ledger.note('server-error', detail);
    }
  }

  #source(course: Course): RecordSource {
    return { orgUnitId: course.orgUnitId, courseName: course.name, ...(this.#origin === undefined ? {} : { origin: this.#origin }) };
  }

  async #list(capability: Capability, params: UrlParams, ledger: SkipLedger): Promise<unknown> {
    const found = await this.#optional(() => this.#client.fetchList(capability, params));
    if (found !== UNAVAILABLE) return found;
    ledger.note('capability-unavailable', capability);
    return [];
  }

  /** The grade book, or null when this course keeps its items or its marks closed: items alone would read as "no grade yet". */
  async #gradeBook(orgUnitId: string, ledger: SkipLedger): Promise<{ rows: GradeRow[]; final: unknown } | null> {
    const items = await this.#optional(() => this.#client.fetchList('gradeItems', { orgUnitId }));
    const values = await this.#optional(() => this.#client.fetchList('gradeValues', { orgUnitId }));
    if (items === UNAVAILABLE || values === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'grades');
      return null;
    }
    const categories = await this.#list('gradeCategories', { orgUnitId }, ledger);
    // A 404 here only says the final grade is not released, so it is not a gap in the crawl.
    const final = await this.#optional(() => this.#client.fetch('finalGrade', { orgUnitId }));
    return { rows: parseGrades(items, values, categories), final: final === UNAVAILABLE ? null : final };
  }

  async readGrades(course: Course): Promise<{ rows: readonly GradeRow[]; final: unknown } | null> {
    return this.#gradeBook(course.orgUnitId, new SkipLedger());
  }

  /** Null when the course keeps its calendar closed, which is not the same as an empty one. */
  async readEvents(course: Course): Promise<readonly CourseEvent[] | null> {
    const raw = await this.#optional(() => this.#client.fetchList('courseEvents', { orgUnitId: course.orgUnitId }));
    return raw === UNAVAILABLE ? null : parseEvents(raw, course.orgUnitId);
  }

  /** Grades, quizzes, surveys, checklists, the calendar and the outline: one page each, written from D2L's data. */
  async #crawlRecords(course: Course, ledger: SkipLedger): Promise<Topic[]> {
    const { orgUnitId } = course;
    const source = this.#source(course);
    const found: (Topic | null)[] = [];
    const write = async (kind: Topic['kind'], make: () => Promise<void>): Promise<void> => {
      if (this.#wants(kind)) await this.#guard(ledger, kind, make);
    };
    await write('grades', async () => {
      const book = await this.#gradeBook(orgUnitId, ledger);
      if (book !== null) found.push(gradesTopic(source, book.rows, book.final));
    });
    await write('quiz', async () => { found.push(...quizTopics(source, await this.#list('quizzes', { orgUnitId }, ledger))); });
    await write('survey', async () => { found.push(...surveyTopics(source, await this.#list('surveys', { orgUnitId }, ledger))); });
    await write('checklist', async () => {
      for (const checklist of objects(await this.#list('checklists', { orgUnitId }, ledger))) {
        const checklistId = String(checklist['ChecklistId'] ?? '');
        if (checklistId !== '') found.push(checklistTopic(source, checklist, await this.#list('checklistItems', { orgUnitId, checklistId }, ledger)));
      }
    });
    await write('calendar', async () => { found.push(calendarTopic(source, parseEvents(await this.#list('courseEvents', { orgUnitId }, ledger), orgUnitId))); });
    await write('overview', async () => {
      // Most courses have no introduction, and D2L says so with a 404.
      const overview = await this.#optional(() => this.#client.fetch('overview', { orgUnitId }));
      const toc = await this.#optional(() => this.#client.fetch('contentToc', { orgUnitId }));
      if (toc === UNAVAILABLE) ledger.note('capability-unavailable', 'contentToc');
      found.push(overviewTopic(source, overview === UNAVAILABLE ? null : overview, toc === UNAVAILABLE ? null : toc));
    });
    return found.filter((topic) => topic !== null);
  }

  /** The deadline's own page on Avenue, from the ids in its key. */
  #withUrl(deadline: Deadline): Deadline {
    const origin = this.#origin ?? AVENUE_ORIGIN;
    const { orgUnitId } = deadline;
    const [kind, ...rest] = deadline.id.split('-');
    const key = rest.join('-');
    const pages: Record<string, string> = {
      dropbox: `/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${orgUnitId}&db=${key}`,
      quiz: `/d2l/lms/quizzing/user/quiz_summary.d2l?ou=${orgUnitId}&qi=${key}`,
      calendar: `/d2l/le/calendar/${orgUnitId}/event/${key}/detailsview`,
    };
    const page = pages[kind ?? ''];
    return page === undefined ? deadline : { ...deadline, url: `${origin}${page}` };
  }

  async listTopics(course: Course): Promise<readonly Topic[]> {
    return (await this.crawlCourse(course)).topics;
  }

  async #crawlContent(orgUnitId: string, ledger: SkipLedger, topics: Topic[]): Promise<void> {
    // An error on the root is not guarded: a course with no content at all is a course that could not be read.
    const root = await this.#client.fetch('contentRoot', { orgUnitId });
    if (root === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'contentRoot');
      return;
    }
    // Each root module is resolved through moduleStructure rather than through
    // its own inlined Structure. A topic sitting directly under a top-level
    // module appears there only as a stub with no TopicType and no Url, and
    // walking the stubs silently dropped every such file.
    for (const module of parseRootModules(root, ledger)) {
      await this.#walk(orgUnitId, [module], [], topics, 0, ledger);
    }
  }

  async #walk(
    orgUnitId: string,
    items: readonly StructureItem[],
    modulePath: readonly string[],
    sink: Topic[],
    depth: number,
    ledger: SkipLedger,
  ): Promise<void> {
    for (const item of items) {
      if (item.kind === 'topic') {
        const topic = toContentTopic(item, orgUnitId, modulePath, this.#origin, ledger);
        if (topic !== null) sink.push(topic);
        continue;
      }
      if (depth >= MAX_MODULE_DEPTH) {
        ledger.note('depth-limit', `module ${item.id}`);
        continue;
      }
      await this.#guard(ledger, `module ${item.title}`, async () => {
        const structure = await this.#client.fetch('moduleStructure', { orgUnitId, moduleId: item.id });
        if (structure === UNAVAILABLE) {
          // The whole subtree under this module is now missing from the crawl.
          ledger.note('module-unreadable', `module ${item.id}`);
          return;
        }
        await this.#walk(orgUnitId, parseStructure(structure, ledger), [...modulePath, item.title], sink, depth + 1, ledger);
      });
    }
  }

  async #crawlAnnouncements(orgUnitId: string, ledger: SkipLedger): Promise<Topic[]> {
    const news = await this.#client.fetch('news', { orgUnitId });
    if (news === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'news');
      return [];
    }
    return parseAnnouncements(news, orgUnitId, this.#origin);
  }

  async #crawlAssignments(
    course: Course,
    ledger: SkipLedger,
    deadlines: Deadline[],
    ignored: string[],
    /** Null when only the deadlines are wanted. */
    topics: Topic[] | null,
  ): Promise<void> {
    const { orgUnitId } = course;
    const raw = await this.#client.fetch('dropboxFolders', { orgUnitId });
    if (raw === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'dropboxFolders');
      return;
    }
    let teams: ReadonlyMap<string, string> | null = null;
    const details = new Map(objects(raw).map((folder) => [String(folder['Id']), folder]));
    const read = async (folder: AssignmentFolder): Promise<void> => {
      topics?.push(...folder.attachments);
      const submissions = await this.#client.fetch('dropboxSubmissions', {
        orgUnitId,
        folderId: folder.id,
      });
      // Some folders refuse this route and still show the student their submissions on a page.
      const groupSet = String(details.get(folder.id)?.['GroupTypeId'] ?? '');
      if (submissions === UNAVAILABLE && groupSet !== '' && teams === null) {
        const listed = await this.#optional(() => this.#client.fetchPage(foldersPage(orgUnitId)));
        teams = listed === UNAVAILABLE ? new Map() : parseTeams(listed, raw);
      }
      const groupId = groupSet === '' ? '0' : (teams?.get(groupSet) ?? null);
      // Without a team there is no history to ask for, and Avenue answers such a request with an error.
      const page = submissions === UNAVAILABLE && groupId !== null
        ? await this.#optional(() => this.#client.fetchPage(historyAddress(orgUnitId, folder.id, groupId))) : UNAVAILABLE;
      const history = typeof page === 'string' ? parseHistoryFiles(page, orgUnitId, folder.id, folder.name, this.#origin) : [];
      if (submissions === UNAVAILABLE && page === UNAVAILABLE) {
        ledger.note('capability-unavailable', `dropboxSubmissions folder ${folder.id}`);
      }
      if (folder.dueDate !== null) {
        const submittedAt = submissions === UNAVAILABLE
          ? (history.length === 0 ? null : (history.map((item) => item.submittedAt ?? '').sort().pop() || UNDATED_SUBMISSION))
          : latestSubmissionDate(submissions);
        deadlines.push({
          id: `dropbox-${folder.id}`,
          orgUnitId,
          title: folder.name,
          dueAt: folder.dueDate,
          ...(submittedAt === null ? {} : { submittedAt }),
        });
      } else {
        ignored.push(`${folder.name} (assignment folder with no due date)`);
      }
      if (topics === null) return;
      if (submissions !== UNAVAILABLE) topics.push(...parseSubmissions(submissions, orgUnitId, folder.id, folder.name, this.#origin));
      topics.push(...history.map((item) => item.topic));
      const record = assignmentTopic(this.#source(course), details.get(folder.id) ?? {}, submissions === UNAVAILABLE ? null : submissions, groupId ?? '0',
        history.map((item) => ({ name: item.topic.title, url: item.topic.downloadUrl ?? '', submittedAt: item.submittedAt })));
      if (record !== null) topics.push(record);
    };
    for (const folder of parseAssignmentFolders(raw, orgUnitId, this.#origin)) {
      // A page written without its submissions would replace one that has them, so an error leaves the folder alone.
      await this.#guard(ledger, `assignment ${folder.name}`, () => read(folder));
    }
  }

  /** A route a course may not offer: any 4xx means "not here", while a lapsed session still throws. */
  async #optional<T>(ask: () => Promise<T>): Promise<T | typeof UNAVAILABLE> {
    try {
      return await ask();
    } catch (error) {
      if (error instanceof Error && /failed with 4(?!29)\d\d/.test(error.message)) return UNAVAILABLE;
      throw error;
    }
  }

  /** Quiz and course-calendar due dates. A course without the tool is just skipped. */
  async #crawlDueDates(orgUnitId: string, ledger: SkipLedger, ignored: string[]): Promise<Deadline[]> {
    const found: Deadline[] = [];
    const quizzes = await this.#optional(() => this.#client.fetchList('quizzes', { orgUnitId }));
    if (quizzes === UNAVAILABLE) ledger.note('capability-unavailable', 'quizzes');
    else found.push(...parseQuizDeadlines(quizzes).map((item) => ({ ...item, orgUnitId })));
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const events = await this.#optional(() => this.#client.fetchList('calendarEvents', {
      orgUnitId,
      from: new Date(now - 7 * day).toISOString(),
      to: new Date(now + 180 * day).toISOString(),
    }));
    if (events === UNAVAILABLE) ledger.note('capability-unavailable', 'calendarEvents');
    else {
      found.push(...parseCalendarDeadlines(events).map((item) => ({ ...item, orgUnitId })));
      ignored.push(...ignoredCalendarTitles(events).map((title) => `${title} (calendar entry)`));
    }
    return found;
  }

  async #crawlDiscussions(course: Course, ledger: SkipLedger, topics: Topic[]): Promise<void> {
    const { orgUnitId } = course;
    const raw = await this.#client.fetch('discussionForums', { orgUnitId });
    if (raw === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'discussionForums');
      return;
    }
    const forums = new Map(objects(raw).map((forum) => [String(forum['ForumId'] ?? forum['Id']), forum]));
    for (const forum of parseForums(raw)) {
      const rawTopics = await this.#client.fetch('discussionTopics', {
        orgUnitId,
        forumId: forum.id,
      });
      if (rawTopics === UNAVAILABLE) {
        ledger.note('capability-unavailable', `discussionTopics forum ${forum.id}`);
        continue;
      }
      const about = new Map(objects(rawTopics).map((topic) => [String(topic['TopicId'] ?? topic['Id']), topic]));
      for (const discussion of parseDiscussionTopics(rawTopics)) {
        const description = discussionTopic(this.#source(course), forums.get(forum.id) ?? {}, about.get(discussion.id) ?? {});
        if (description !== null) topics.push(description);
        const posts = await this.#client.fetch('discussionPosts', {
          orgUnitId,
          forumId: forum.id,
          topicId: discussion.id,
        });
        if (posts === UNAVAILABLE) {
          ledger.note('capability-unavailable', `discussionPosts topic ${discussion.id}`);
          continue;
        }
        topics.push(...parsePosts(posts, orgUnitId, forum.name, discussion.name));
      }
    }
  }
}
