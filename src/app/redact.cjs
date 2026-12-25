'use strict';

// Replaces personal information in text with labels such as [Student 12]. Fixed rules and the student's own class
// lists decide; nothing here calls a model or the network. What counts follows FIPPA's definition of personal
// information and McMaster's Data and Information Classification Policy. Pure, so each rule is unit-tested.

const OWN_NUMBER = 'student number';

const WORD = /[\p{L}\p{M}]+(?:['’](?!s\b)[\p{L}\p{M}]+)*/gu;
// What may stand between the words of one name: "Smith, John", "John_Smith", "Smith | John", "John (Jack) Smith", or the
// width of a table column.
const GAP = /^[\s,_|.()"“”\-‐-―]{1,60}$/u;
const ASIDE = /^[ \t()"“”]{1,4}$/;
const STAFF_ROLE = /instructor|professor|teaching|\bta\b|developer|coordinator|faculty|staff|librarian|admin/i;
const PERSONAL_MAIL = /@(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton|protonmail|qq|163|rogers|bell|sympatico|cogeco)\.(?:com|ca|me|net|cn)$/i;
// Also ordinary words, so alone they are not taken for a person named earlier in the document.
const ORDINARY = new Set(['may', 'april', 'june', 'august', 'summer', 'will', 'mark', 'art', 'bill', 'page', 'price', 'long', 'young', 'grant', 'law', 'field', 'power', 'best', 'new', 'the', 'you', 'can', 'and', 'for', 'her', 'his', 'see', 'our', 'king', 'day', 'major',
  'van', 'von', 'der', 'den', 'del', 'dos', 'los', 'bin', 'ibn', 'abu']);
const isTelling = (part) => part.length > 2 && !ORDINARY.has(part);

const keyOf = (word) => word.normalize('NFKD').replace(/[\p{M}'’]/gu, '').toLowerCase();
const partsOf = (name) => (String(name || '').match(WORD) || []).map(keyOf).filter((part) => part.length > 1);

// rows: { id, first, last, display, user, course, role }, one per person and course.
function buildPeople(rows, ownUser = '') {
  const people = new Map();
  for (const row of rows) {
    const person = people.get(row.id) || { name: `${row.first} ${row.last}`.trim() || row.display, first: partsOf(row.first), last: partsOf(row.last), forms: [], user: String(row.user || '').toLowerCase(), staffIn: new Set(), isStudent: false };
    if (STAFF_ROLE.test(row.role)) person.staffIn.add(row.course); else person.isStudent = true;
    const shown = partsOf(row.display);
    if (shown.length > 1) person.forms.push(shown);
    people.set(row.id, person);
  }
  const names = new Map();
  const longest = new Map();
  const users = new Map();
  for (const person of people.values()) {
    if (person.user) users.set(person.user, person);
    const { first, last } = person;
    if (first.length && last.length) {
      person.forms.push([...first, ...last], [...last, ...first], [first[0], ...last], [...last, first[0]], [first[0], last.at(-1)], [last.at(-1), first[0]]);
      // People go by a second given name, or by half of a double surname.
      for (const one of first.filter(isTelling)) for (const other of last.filter(isTelling)) person.forms.push([one, other], [other, one]);
      // File names often run a name together.
      for (const joined of [first.join('') + last.join(''), last.join('') + first.join('')]) if (joined.length >= 8) person.forms.push([joined]);
    }
    for (const form of person.forms) {
      const key = form.join(' ');
      const known = names.get(key);
      if (!known) names.set(key, [person]); else if (!known.includes(person)) known.push(person);
      longest.set(form[0], Math.max(longest.get(form[0]) || 0, form.length));
    }
    delete person.forms;
  }
  const own = users.get(String(ownUser).toLowerCase()) || null;
  const called = own?.name.match(WORD)?.[0] || '';
  return { names, longest, users, own, called, size: people.size };
}

// Someone acting in a professional role is not personal information: staff in the course at hand, or anywhere if they
// are never a student. A teaching assistant is a classmate in every other course.
const isStaff = (person, course) => person.staffIn.has(course) || (person.staffIn.size > 0 && !person.isStudent);

const digits = (text) => text.replace(/\D/g, '');
function luhn(number) {
  let sum = 0;
  [...number].reverse().forEach((digit, index) => { const n = Number(digit) * (index % 2 ? 2 : 1); sum += n > 9 ? n - 9 : n; });
  return sum % 10 === 0;
}

const EMAIL = /[\p{L}\p{N}_.+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const URL_TEXT = /https?:\/\/[^\s"'<>]+/g;
const SECRET_PARAMETER = /[?&](?:pwd|password|passcode|passwd)=([^&#\s"'<>]+)/gi;
// [pattern, label type, optional test]. The value is the first group, or the whole match.
const LABELLED = [
  [SECRET_PARAMETER, 'Password'],
  [/\b(?:password|passcode|passwd|access code|enroll?ment key)\b["'”]?[ \t]*:[ \t]*["'“]?([^\s"'”(){}<>]{4,64})(?!\S*\()/gi, 'Password'],
  [/\b(?:password|passcode|access code|enroll?ment key)\b[ \t]*(?:is|=)[ \t]*["'“]?((?=\S*\d)[^\s"'”(){}<>]{4,64})/gi, 'Password'],
  [/\bPIN\b[ \t]*(?:is|:|=)?[ \t]*(\d{4,8})\b/g, 'Password'],
  [/\b(?:S\.?I\.?N\.?|social insurance(?: number)?)\b[^\d\n]{0,20}(\d{3}[ -]?\d{3}[ -]?\d{3})(?!\d)/g, 'ID number'],
  [/\b(?:health card|OHIP|passport|driver'?s licen[cs]e)\b[^\d\n]{0,25}([A-Z]{0,2}\d[\dA-Z -]{5,18}\d(?:[ -]?[A-Z]{2}\b)?)/gi, 'ID number'],
  [/\b(?:account|transit)[ \t]*(?:number|no\.?|#)[ \t]*:?[ \t]*(\d[\d -]{3,16}\d)/gi, 'ID number'],
  [/(?<![\d.-])(\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}|3\d{3}[ -]\d{6}[ -]\d{5})(?![\d-])/g, 'ID number', (value) => luhn(digits(value))],
  [/\b(?:date of birth|birth ?date|birthday|d\.?o\.?b\.?)[ \t]*[:=-]?[ \t]*((?=[^\n|]{0,12}\d)[\p{L}\d][^\n|;]{3,24})/giu, 'Birth date'],
  [/\b(?:home|mailing|permanent|residential|street) address[ \t]*[:=-][ \t]*([^\n|]{6,100})/gi, 'Address'],
  [/\b(\d{1,6}[ \t]+(?:[\p{L}\d.'’-]{1,30}[ \t]+){1,5}(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Cres|Crescent|Blvd|Boulevard|Lane|Ln|Court|Crt|Ct|Way|Pl|Place|Terrace|Trail|Circle)\b[^\n]{0,60}\n?[^\n]{0,40}?\b[A-Z]\d[A-Z][ -]?\d[A-Z]\d)\b/gu, 'Address', (value) => !/\b1280 Main\b|\bL8S ?4/i.test(value)],
  [/\b(?:student|person|employee)[ \t]*(?:id|no\.?|num(?:ber)?|#)[ \t]*[:#=]?[ \t]*(\d{7}|\d{3}[ -]\d{3}[ -]\d{3})(?!\d)/gi, 'Student number'],
];
// McMaster numbers are nine digits, and today's start with 400. Those are taken anywhere; any other nine digits only when they stand alone.
const NUMBER_400 = /(?<!\d|\d\.)400\d{6}(?!\d)/g;
const NUMBER_ANY = /(?<![\d.\-/=]|\d,)\d{9}(?!\d|[.\-]\d)/g;
const PHONE = /(?<![\d.\-])(?:\+?1[ .-]?)?(?:\([2-9]\d{2}\) ?|[2-9]\d{2}[.-])\d{3}[ .-]\d{4}(?!\d|[.-]\d)|(?<=\b(?:phone|tel|telephone|cell|mobile|text|call)\b[^\d\n]{0,12})(?:\+?1 ?)?[2-9]\d{2} ?\d{3} ?\d{4}(?!\d)/gi;
// McMaster's main line, and toll-free numbers.
const PUBLIC_PHONE = /^1?(?:9055259140|8(?:00|33|44|55|66|77|88)\d{7})/;
const NAME_LABEL = /(?:^|\n)[ \t|]*(?:(student(?:'s)? name|full name|name|names|submitted by|(?:group|team|lab) (?:members?|partners?)|partners?)|(authors?|written by|prepared by|created by|by))[ \t]*[:|][ \t]*([^\n|]{3,300})/gi;
const PROPER_NAME = /^(?:[\p{Lu}][\p{L}'’.-]*)(?:[ \t]+[\p{Lu}][\p{L}'’.-]*){1,3}$/u;
// Fields that hold a person in Avenue's own data.
const DATA_FIELD = /"((?:[A-Za-z]*User)?DisplayName|FirstName|MiddleName|LastName|UserName|Username|UniqueName|(?:External)?Email|OrgDefinedId|Pronouns|ProfileIdentifier|(?:PostingUser|User)(?:Id|Identifier|Name))"\s*:\s*(?:"([^"\n]{1,200})"|(\d{3,}))/g;
const FIELD_TYPE = (field) => (/Email/.test(field) ? 'Email' : /^User[nN]ame$|UniqueName/.test(field) ? 'MacID' : /OrgDefinedId/.test(field) ? 'Student number' : /Id(entifier)?$/.test(field) ? 'ID number' : 'Person');
// Beside its label, or where an address names a person.
const MACID_LABEL = /(?:\bmac[ _-]?id\b[ \t]*(?:is|[:#=|])?[ \t]*|[?&](?:user(?:_?name|_?id)?|who|login|author|owner|student)=|\/~)([a-z][a-z0-9]{2,15})\b/gi;
const LABEL = /\[(?:Student|Person|Student number|MacID|Email|Phone|ID number|Birth date|Address|Password) \d+\]/g;

// A table of people also lists some who are on no class list, such as those who left the course. A row that ends the way
// the rows of known people do ("… T04 12 9:30 Gym") is a person too.
// shortcut: needs one row per line, so a spreadsheet read out cell by cell gets no help; upgrade if one shows up.
const ROSTER_ROWS = 5;
const MAX_ROW_NAME = 90;
const endingOf = (text) => text.trimEnd().replace(/\p{L}+|\d+|\s+|[^\p{L}\d\s]/gu, (part) => (/\p{L}/u.test(part) ? '\\p{L}+' : /\d/.test(part) ? '\\d+' : /\s/.test(part) ? '\\s+' : `\\u{${part.codePointAt(0).toString(16)}}`));

// labelFor(type, value) gives the label for a value, or null for one the student marked as not personal.
// Returns the new text and how often each label was used.
function redact(text, { people, labelFor, ownNumber = '', course = '', isStudentWork = false }) {
  const source = String(text ?? '');
  const spans = [];
  const taken = new Uint8Array(source.length);
  const isFree = (start, end) => { for (let i = start; i < end; i += 1) if (taken[i]) return false; return true; };
  const keep = (start, end) => taken.fill(1, start, end);
  const hide = (start, end, type, value, person = null) => {
    if (end <= start || !isFree(start, end)) return;
    keep(start, end);
    const label = labelFor(type, value);
    if (label) spans.push({ start, end, label, person });
  };
  const hidePerson = (start, end, person) => hide(start, end, person === people.own ? 'You' : 'Student', person === people.own ? 'name' : person.name, person);
  const hideUser = (start, end, person) => hide(start, end, person === people.own ? 'You' : 'MacID', person === people.own ? 'MacID' : person.user, person);
  const hideNumber = (start, end) => { const value = digits(source.slice(start, end)); if (value === ownNumber) hide(start, end, 'You', OWN_NUMBER); else hide(start, end, 'Student number', value); };

  for (const match of source.matchAll(LABEL)) keep(match.index, match.index + match[0].length);
  if (people.called) for (const own of ['', "'s MacID", "'s email", `'s ${OWN_NUMBER}`].map((rest) => `[${people.called}${rest}]`)) for (let at = source.indexOf(own); at !== -1; at = source.indexOf(own, at + 1)) keep(at, at + own.length);

  const strangers = new Set(); // where an email of someone unknown stands, left alone unless a table shows it is a student's
  for (const match of source.matchAll(EMAIL)) {
    const [address] = match;
    const end = match.index + address.length;
    const [local] = address.toLowerCase().split('@');
    const person = people.users.get(local) || people.names.get(partsOf(local.replace(/[._]/g, ' ')).join(' '))?.[0];
    if (person && isStaff(person, course)) keep(match.index, end);
    else if (person) hide(match.index, end, person === people.own ? 'You' : 'Email', person === people.own ? 'email' : address.toLowerCase(), person);
    else if (PERSONAL_MAIL.test(address) || (isStudentWork && /mcmaster\.ca$/i.test(address))) hide(match.index, end, 'Email', address.toLowerCase());
    else { keep(match.index, end); strangers.add(match.index); }
  }
  for (const [pattern, type, test] of LABELLED) {
    for (const match of source.matchAll(pattern)) {
      const value = match[1].trimEnd();
      const start = match.index + match[0].lastIndexOf(match[1]);
      if (test && !test(value)) continue;
      if (type === 'Student number') hideNumber(start, start + value.length); else hide(start, start + value.length, type, value);
    }
  }
  for (const match of source.matchAll(NUMBER_400)) hideNumber(match.index, match.index + match[0].length);
  // An address is full of long numbers that name a page, not a person.
  const addresses = [...source.matchAll(URL_TEXT)].map((match) => [match.index, match.index + match[0].length]);
  const inAddress = (at) => addresses.some(([start, end]) => at >= start && at < end);
  for (const match of source.matchAll(NUMBER_ANY)) if (!inAddress(match.index)) hideNumber(match.index, match.index + match[0].length);
  for (const match of source.matchAll(PHONE)) if (!PUBLIC_PHONE.test(digits(match[0])) && !inAddress(match.index)) hide(match.index, match.index + match[0].length, 'Phone', digits(match[0]));

  // Full names. The longest match wins, and a staff name uses up its words so no classmate is seen inside it.
  const words = [...source.matchAll(WORD)].map((match) => ({ key: keyOf(match[0]), start: match.index, end: match.index + match[0].length, isLower: /^\p{Ll}/u.test(match[0]) }));
  const named = new Set();
  const between = (j) => source.slice(words[j - 1].end, words[j].start);
  // The longest name that starts at word i, or null. `skip` is one word to pass over.
  const nameAt = (i, skip) => {
    const most = people.longest.get(words[i].key) || 0;
    let best = null;
    let form = '';
    for (let j = i, count = 0; j < words.length && count < most; j += 1) {
      if (j > i && !GAP.test(between(j))) break;
      if (j === skip || words[j].key.length === 1) continue; // a middle initial
      form = count ? `${form} ${words[j].key}` : words[j].key;
      count += 1;
      const found = people.names.get(form);
      if (found) best = { found, last: j };
    }
    return best;
  };
  for (let i = 0; i < words.length; i += 1) {
    if (!people.longest.has(words[i].key)) continue;
    let best = nameAt(i);
    // A nickname or middle name that the class list does not have: "John (Jack) Smith", "John Paul Smith".
    if (!best && i + 2 < words.length && !words[i + 1].isLower && ASIDE.test(between(i + 1)) && ASIDE.test(between(i + 2))) best = nameAt(i, i + 1);
    if (!best) continue;
    const { found, last } = best;
    // "will power" is not Will Power, but classmates do write names in lower case.
    if (!isStudentWork && (words[i].isLower || words[last].isLower)) continue;
    const person = found.includes(people.own) ? people.own : found[0];
    // A classmate who shares a name with someone teaching elsewhere is still a classmate.
    if (found.some((one) => one.staffIn.has(course)) || found.every((one) => isStaff(one, course))) keep(words[i].start, words[last].end);
    else { hidePerson(words[i].start, words[last].end, person); named.add(person); }
    i = last;
  }

  // Once a document names someone, their first name, last name or MacID alone is that person too.
  const alone = new Map();
  for (const person of named) for (const part of [...person.first, ...person.last]) if (isTelling(part) && !alone.has(part)) alone.set(part, person);
  if (alone.size) for (const word of words) if (!word.isLower && alone.has(word.key)) hidePerson(word.start, word.end, alone.get(word.key));

  const labelledIds = new Set([...source.matchAll(MACID_LABEL)].map((match) => match.index + match[0].length - match[1].length));
  for (const match of source.matchAll(/(?<![\p{L}\p{N}@.-])[a-z][a-z0-9]{2,15}(?![\p{L}\p{N}@])/giu)) {
    const person = people.users.get(match[0].toLowerCase());
    const isLabelled = labelledIds.has(match.index);
    if (!person) { if (isLabelled && /\d/.test(match[0])) hide(match.index, match.index + match[0].length, 'MacID', match[0].toLowerCase()); continue; }
    if (isStaff(person, course)) continue;
    // Many MacIDs are also words, so letters alone count only beside a label, for the student, or for someone named here.
    if (isLabelled || (person === people.own && match[0].length > 3) || (named.has(person) && !inAddress(match.index)) || (/\d/.test(match[0]) && match[0].length > 4)) hideUser(match.index, match.index + match[0].length, person);
  }

  if (named.size >= ROSTER_ROWS) {
    const known = spans.filter((span) => span.person).sort((a, b) => a.start - b.start);
    const rows = [];
    let next = 0;
    for (const { 0: line, index: start } of source.matchAll(/[^\n]+/g)) {
      const row = { line, start, person: null, ending: '' };
      for (; next < known.length && known[next].start < start + line.length; next += 1) { row.person = known[next].person; row.ending = line.slice(Math.max(0, known[next].end - start)); }
      rows.push(row);
    }
    const endings = new Map();
    for (const { person, ending } of rows) if (person && ending.length < MAX_ROW_NAME && /\d/.test(ending)) endings.set(endingOf(ending), (endings.get(endingOf(ending)) || 0) + 1);
    // The commonest ending first: a rarer one can begin with a middle name that no class list has.
    const usual = [...endings].filter(([, count]) => count >= ROSTER_ROWS).sort((a, b) => b[1] - a[1]).map(([ending]) => new RegExp(`${ending}\\s*$`, 'u'));
    for (const { line, start, person } of usual.length ? rows : []) {
      if (line.length > MAX_ROW_NAME * 2) continue;
      const length = usual.find((ending) => ending.test(line))?.exec(line).index;
      if (!length || length > MAX_ROW_NAME) continue;
      const pieces = [...line.slice(0, length).matchAll(/[^\s,|()]*@[^\s,|()]+|[^\s,|()-]+/g)].map((match) => ({ text: match[0], start: start + match.index, end: start + match.index + match[0].length }));
      let name = null;
      const hideName = () => { if (name) { if (person) hidePerson(name.start, name.end, person); else hide(name.start, name.end, 'Person', source.slice(name.start, name.end)); } name = null; };
      for (const piece of pieces) {
        const isLast = piece === pieces.at(-1);
        if (strangers.has(piece.start)) { taken.fill(0, piece.start, piece.end); hideName(); hide(piece.start, piece.end, 'Email', piece.text.toLowerCase()); }
        else if (!isFree(piece.start, piece.end) || !/\p{L}/u.test(piece.text)) hideName();
        else if (isLast && pieces.length > 1 && /^[a-z][a-z0-9]{2,15}$/.test(piece.text)) { hideName(); hide(piece.start, piece.end, 'MacID', piece.text); }
        else name = { start: name?.start ?? piece.start, end: piece.end };
      }
      hideName();
    }
  }

  for (const match of source.matchAll(NAME_LABEL)) {
    if (match[2] && !isStudentWork) continue; // the author of a course handout is a professional or a public figure
    let at = match.index + match[0].length - match[3].length;
    for (const piece of match[3].split(/(,|;|&|\/|\band\b)/)) {
      const name = piece.trim();
      const start = at + piece.indexOf(name);
      if (PROPER_NAME.test(name)) hide(start, start + name.length, 'Person', name);
      at += piece.length;
    }
  }
  for (const match of source.matchAll(DATA_FIELD)) {
    const value = match[2] ?? match[3];
    const start = match.index + match[0].lastIndexOf(value);
    hide(start, start + value.length, FIELD_TYPE(match[1]), value);
  }

  const found = new Map();
  if (!spans.length) return { text: source, found };
  spans.sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const { start, end, label } of spans) {
    out += source.slice(at, start) + label;
    at = end;
    found.set(label, (found.get(label) || 0) + 1);
  }
  return { text: out + source.slice(at), found };
}

module.exports = { redact, buildPeople, keyOf, OWN_NUMBER };
