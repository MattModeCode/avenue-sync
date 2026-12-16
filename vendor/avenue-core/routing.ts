/**
 * Map a D2L course and topic onto a place under the download root.
 *
 * Pure, no I/O. Two decisions live here:
 *
 *  1. Which folder a D2L course belongs to (`courseFolderName`): its code, sanitised.
 *
 *  2. Where one topic lands inside that folder (`classifyTopic`): the media
 *     buckets under `_media/`, or one of the course's fixed subfolders. Media
 *     classification runs first and wins regardless of D2L's own kind, because
 *     a video is a video whether D2L calls it a file or an assignment
 *     submission.
 */
import { sanitizeSegment, splitExtension } from './paths.js';
import type { Course, Topic } from './types.js';

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.m4v', '.mov', '.avi', '.mkv', '.webm', '.ts', '.m3u8',
]);

const AUDIO_EXTENSIONS = new Set([
  '.m4a', '.mp3', '.aac', '.wav', '.flac', '.ogg', '.opus',
]);

const TRANSCRIPT_EXTENSIONS = new Set(['.vtt', '.srt']);

export type MediaBucket = 'recordings' | 'audio' | 'transcripts';
export type CourseFolder = 'Assignments' | 'Course documents' | 'Tutorials' | 'Syllabus';

export type Route =
  | { readonly area: 'media'; readonly bucket: MediaBucket }
  | { readonly area: 'course'; readonly folder: CourseFolder };

/** A trailing D2L section code: a lone letter, or a letter plus two digits. */
const SECTION_SUFFIX = /(?:[A-Z]\d{2}|[A-Z])$/;

/** Upper-case, alphanumeric-only form of a course code, for matching. */
export function normaliseCourseCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Drop one trailing section suffix, but only when what remains still ends in
 * a digit — every real course code here does, so a strip that would leave a
 * bare letter behind was never a section suffix to begin with.
 */
function stripSection(normalised: string): string {
  const stripped = normalised.replace(SECTION_SUFFIX, '');
  return /\d$/.test(stripped) ? stripped : normalised;
}

/**
 * The folder name for a D2L course: its code with any trailing section ("C02") dropped, or its name when it
 * has no code. Never empty.
 */
export function courseFolderName(course: Course): string {
  if (course.code.trim() !== '') return sanitizeSegment(course.code.replace(/\s+[A-Z]\d{2}$/, ''));
  return sanitizeSegment(course.name);
}

/** The name whose extension tells us what kind of bytes a topic carries. */
function candidateFileName(topic: Topic): string {
  if (topic.suggestedFileName !== null && topic.suggestedFileName !== '') {
    return topic.suggestedFileName;
  }
  if (topic.downloadUrl !== null) {
    try {
      const url = new URL(topic.downloadUrl);
      const last = url.pathname.split('/').filter((part) => part !== '').pop();
      if (last !== undefined && last !== '') return last;
    } catch {
      // Not a parseable URL; fall through to the title.
    }
  }
  return topic.title;
}

function mediaBucketFor(topic: Topic): MediaBucket | null {
  const { ext } = splitExtension(candidateFileName(topic));
  const lower = ext.toLowerCase();
  if (VIDEO_EXTENSIONS.has(lower)) return 'recordings';
  if (AUDIO_EXTENSIONS.has(lower)) return 'audio';
  if (TRANSCRIPT_EXTENSIONS.has(lower)) return 'transcripts';
  return null;
}

const SYLLABUS_PATTERN = /syllabus|course outline|course info/i;
const TUTORIAL_PATTERN = /tutorial/i;

function courseFolderFor(topic: Topic): CourseFolder {
  if (topic.kind === 'assignment' || topic.kind.startsWith('assignment-')) return 'Assignments';
  const haystack = [topic.title, ...topic.modulePath].join(' / ');
  if (SYLLABUS_PATTERN.test(haystack)) return 'Syllabus';
  if (TUTORIAL_PATTERN.test(haystack)) return 'Tutorials';
  return 'Course documents';
}

/**
 * Where one topic belongs: a media bucket by file extension, or a course
 * subfolder by kind and title/module-path keywords. Media classification is
 * checked first and wins outright — a video attached to an assignment is
 * still a video.
 */
export function classifyTopic(topic: Topic, _course: Course): Route {
  const bucket = mediaBucketFor(topic);
  if (bucket !== null) return { area: 'media', bucket };
  return { area: 'course', folder: courseFolderFor(topic) };
}
