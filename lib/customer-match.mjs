/**
 * Decides which records belong to the same person. Sharing a phone or email is
 * not enough: families share a phone, and forms get placeholders like
 * none@none.com. The first name has to agree too. Pure functions, no database.
 */

import { foldText } from './list-query.mjs';

const PLACEHOLDER_WORDS = new Set([
  'none', 'no', 'na', 'n.a', 'nil', 'null', 'noemail', 'no-email', 'no.email', 'no_email',
  'nomail', 'notgiven', 'unknown', 'fake', 'asdf', 'abc', 'x', 'xx', 'xxx',
]);
const MIN_NICKNAME_LENGTH = 3;

const digitsOf = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
};

/** The digits of a phone that could identify someone, or ''. */
export function usablePhone(phone) {
  const digits = digitsOf(phone);
  if (digits.length < 10 || /^(\d)\1+$/.test(digits) || /^(\d{3})(\d)\2{6}$/.test(digits)) return '';
  if (digits === '1234567890' || digits === digitsOf(process.env.BUSINESS_PHONE)) return '';
  return digits;
}

/** An email that could identify someone, lowercased, or ''. */
export function usableEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  const [local, domain = ''] = clean.split('@');
  const isPlaceholder = PLACEHOLDER_WORDS.has(local) || PLACEHOLDER_WORDS.has(domain.split('.')[0]);
  return !domain || isPlaceholder ? '' : clean;
}

const firstNameOf = (entry) => foldText(entry.firstName).replace(/[^a-z0-9 ]/g, '').trim().split(' ')[0];

/** Same first name, or a short form of it (Dan, Daniel). */
function sameFirstName(a, b) {
  const [short, long] = [firstNameOf(a), firstNameOf(b)].sort((x, y) => x.length - y.length);
  return short === long || (short.length >= MIN_NICKNAME_LENGTH && long.startsWith(short));
}

const keysOf = (entry) => [
  usablePhone(entry.phone) && `p:${usablePhone(entry.phone)}`,
  usableEmail(entry.email) && `e:${usableEmail(entry.email)}`,
].filter(Boolean);

const shareContact = (a, b) => {
  const keys = keysOf(b);
  return keysOf(a).some((k) => keys.includes(k));
};

/**
 * Group entries ({ firstName, phone, email, ... }) by person.
 * A record with no first name joins the one person using its phone or email,
 * and stands alone when several people do.
 * @returns {Array<Array<object>>}
 */
export function groupByPerson(entries) {
  const named = entries.filter(firstNameOf);
  const nameless = entries.filter((e) => !firstNameOf(e));

  const people = named.reduce((groups, entry) => {
    const isSame = (group) => group.some((e) => sameFirstName(e, entry) && shareContact(e, entry));
    return [...groups.filter((g) => !isSame(g)), [...groups.filter(isSame).flat(), entry]];
  }, []);

  return nameless.reduce((groups, entry) => {
    const users = groups.filter((g) => g.some((e) => shareContact(e, entry)));
    if (users.length !== 1) return [...groups, [entry]];
    return groups.map((g) => (g === users[0] ? [...g, entry] : g));
  }, people);
}

/** True when any record in one group has a phone or email used in the other. */
export function groupsShareContact(a, b) {
  return a.some((x) => b.some((y) => shareContact(x, y)));
}
