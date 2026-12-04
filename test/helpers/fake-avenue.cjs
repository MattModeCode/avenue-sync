'use strict';

// A stand-in for Avenue's D2L API: two courses, one with a module holding two files. Everything else answers 404,
// which the crawler reads as "this tool is not offered".
const ORIGIN = 'https://avenue.cllmcmaster.ca';
const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const missing = () => new Response('', { status: 404 });

const FILES = { 10: 'syllabus bytes', 11: 'lecture one bytes' };

// `extras: true` adds an announcement and a quiz due in a week to course 100 (kept off so other tests' counts stay put).
function createFakeAvenue({ extras = false } = {}) {
  const requests = [];
  const fetchFn = async (url) => {
    requests.push(url);
    const { pathname } = new URL(url);
    if (pathname.endsWith('/enrollments/myenrollments/')) {
      return json({
        Items: [
          { OrgUnit: { Id: 100, Name: 'DEMO 1A03: Calculus' }, Access: { IsActive: true } },
          { OrgUnit: { Id: 200, Name: 'SAMP 1B03: Physics' }, Access: { IsActive: true } },
          { OrgUnit: { Id: 300, Name: 'OLD 1A00: Last year' }, Access: { IsActive: false } },
        ],
        PagingInfo: { HasMoreItems: false },
      });
    }
    if (pathname.endsWith('/100/content/root/')) return json([{ Id: 1, Title: 'Week 1', Type: 0 }]);
    if (pathname.endsWith('/100/content/modules/1/structure/')) {
      return json([
        { Id: 10, Title: 'Syllabus', Type: 1, TopicType: 1, Url: '/content/enforced/100/Syllabus.pdf', LastModifiedDate: '2026-09-01T00:00:00Z' },
        { Id: 11, Title: 'Lecture 1 slides', Type: 1, TopicType: 1, Url: '/content/enforced/100/lec1.pdf', LastModifiedDate: '2026-09-02T00:00:00Z' },
      ]);
    }
    if (extras && pathname.endsWith('/100/news/')) {
      return json([{ Id: 55, Title: 'Room change', Body: { Html: '<p>The midterm moves to <b>room 1</b>.</p>' }, LastModifiedDate: '2026-12-02T12:00:00Z' }]);
    }
    if (extras && pathname.endsWith('/100/quizzes/')) return json({ Objects: [{ QuizId: 7, Name: 'Quiz 3', DueDate: new Date(Date.now() + 7 * 864e5).toISOString() }] });
    const download = pathname.match(/\/100\/topics\/files\/download\/(\d+)\/DirectFileTopicDownload$/);
    if (download && FILES[download[1]]) return new Response(FILES[download[1]], { status: 200, headers: { 'content-type': 'application/pdf' } });
    return missing();
  };
  return { fetchFn, requests, ORIGIN };
}

module.exports = { createFakeAvenue };
