'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { refusal, checkAddress } = require('../src/sync/avenue/reach.cjs');

test('ordinary Avenue pages, API routes and course files may be read', () => {
  for (const address of [
    '/d2l/home', '/d2l/home/100', '/d2l/api/le/1.99/100/grades/', '/d2l/api/lp/1.63/enrollments/myenrollments/', '/d2l/lms/grades/my_grades/main.d2l?ou=100',
    '/d2l/lms/quizzing/user/quizzes_list.d2l?ou=100', '/d2l/lms/quizzing/user/quiz_summary.d2l?ou=100&qi=7',
    '/d2l/lms/quizzing/user/quiz_submissions.d2l?qi=7&ou=100', '/d2l/lms/dropbox/user/folder_submit_files.d2l?db=1&ou=100',
    '/d2l/le/content/100/viewContent/5/View', '/content/enforced/100-X/How to delete a login.pdf',
    '/d2l/common/dialogs/quickLink/quickLink.d2l?ou=100&type=coursefile&fileId=a.pdf', 'https://avenue.cllmcmaster.ca/d2l/le/news/100/5/view',
  ]) assert.equal(refusal(address), '', address);
  assert.equal(checkAddress(' /d2l/home '), 'https://avenue.cllmcmaster.ca/d2l/home');
});

test('anything that acts when opened is refused, encoded or not', () => {
  for (const address of [
    '/d2l/logout', '/d2l/login', '/d2l/lp/auth/oauth2/token', '/d2l/api/lp/1.63/auth/soaptoken',
    '/d2l/lms/quizzing/user/attempt/quiz_start_frame.d2l?ou=100&qi=7', '/d2l/lms/quizzing/user/something_new.d2l?qi=7',
    '/d2l/lms/survey/user/attempt/survey_start_frame.d2l?si=1', '/d2l/le/lti/100/toolLaunch/5', '/d2l/LE/LTI/100/x',
    '/d2l/lms/quizzing/user/%61ttempt/quiz_start.d2l', '/d2l/lms/quizzing/user/%2561ttempt/quiz_start.d2l', '/d2l/lms/grades/x/delete?id=1',
    '/d2l/lms/grades/main.d2l?d2l_action=Custom', '/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=lti&rcode=x',
    '/d2l/home/../logout', '/d2l/%2e%2e%2flogout',
  ]) assert.notEqual(refusal(address), '', address);
});

test('only Avenue itself is in reach', () => {
  for (const address of ['https://example.com/d2l/home', 'http://avenue.cllmcmaster.ca/d2l/home', '//example.com/d2l/home', 'https://a@avenue.cllmcmaster.ca/d2l/home', 'https://avenue.cllmcmaster.ca.example.com/d2l/home', '/', '/shib/x', 'file:///etc/passwd']) {
    assert.notEqual(refusal(address), '', address);
  }
  assert.throws(() => checkAddress(''), /Give an Avenue address/);
  assert.throws(() => checkAddress('/d2l/logout'), /signs you in or out/);
});

test('spelling an address differently does not get it past the rules', () => {
  for (const address of ['/d2l/common/dialogs/quickLink/quickLink.d2l?Type=LTI', '/d2l/common/dialogs/quickLink/quickLink.d2l?type=a&type=lti',
    '/d2l//lms/quizzing/user/quiz_take.d2l', '/d2l/lms/discussions/post_delete.d2l', '/d2l/lms/group/group_enroll.d2l',
    '/d2l/%6cogout/%ff', '/d2l/%256cogout/%25ff', '/d2l/le/lt%69/1/toolLaunch/2/%zz', `/d2l/%${'25'.repeat(20000)}`]) assert.notEqual(refusal(address), '', address);
  assert.equal(refusal('/d2l/api/lp/1.63/enrollments/myenrollments/'), '');
  assert.equal(refusal('/content/enforced/1/100%25 done é.pdf'), '');
});

test('pages that list other students are refused', () => {
  for (const address of ['/d2l/lms/classlist/classlist.d2l?ou=100', '/d2l/api/le/1.99/100/classlist/', '/d2l/api/le/1.99/100/classlist/paged/', '/d2l/api/lp/1.63/users/5',
    '/d2l/api/lp/1.63/users/?userName=x', '/d2l/api/lp/1.63/enrollments/orgUnits/100/users/', '/d2l/lms/email/integration/AdaptLegacyPopupData.d2l?ou=100', '/d2l/le/userprofile/5', '/d2l/api/lp/1.63/profile/user/5']) {
    assert.match(refusal(address), /lists other students/, address);
  }
  assert.equal(refusal('/d2l/api/lp/1.63/users/whoami'), '');
});
