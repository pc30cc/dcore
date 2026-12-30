import { describe, expect, it } from 'vitest';
import type { MessageKey } from '../src/i18n/messages';
import { translate, type TranslateValues } from '../src/i18n/translate';
import { setFetchForTests } from '../src/lib/http';
import { isEverybody, paidText, peopleQuery, peopleViewOf, planName, searchPeople, viewWords, type PeopleView } from '../src/lib/people';
import { cityName, personFacts } from '../src/lib/who';
import { adminWith, fakeApi, resetPanel, signInAs } from './panel';
import { person } from './userFixtures';

/** The rules of the list of people: what its address may say, and what a search sends. */

const t = (key: MessageKey, values?: TranslateValues) => translate('en', key, values);
const fa = (key: MessageKey, values?: TranslateValues) => translate('fa', key, values);
const view = (query: string) => peopleViewOf(new URLSearchParams(query));

describe('the view in the address', () => {
  it('goes there and back, in one order whatever was pressed first', () => {
    const all: PeopleView = { city: 112931, gender: 'woman', new: true, plan: true, unliked: true, complaint: true, filter: 'suspended' };
    expect(view(new URLSearchParams(peopleQuery(all)).toString())).toEqual(all);
    expect(new URLSearchParams(peopleQuery({ filter: 'banned', plan: true, city: 5 })).toString()).toBe('city=5&plan=1&filter=banned');
    expect(isEverybody(view(''))).toBe(true);
    expect(isEverybody(view('new=1'))).toBe(false);
  });

  it('leaves out what it cannot mean: a name or a phone put in an address goes nowhere', () => {
    expect(view('q=%D8%B3%D8%A7%D8%B1%D8%A7&search=09121112233&name=sara&phone=0912&city=Tehran&gender=she&new=yes&plan=2&filter=all')).toEqual({});
    expect(view('city=0')).toEqual({});
    expect(view('city=12345678901')).toEqual({});
    // Only a city's number, a word of the list and ones ever go into it.
    for (const value of Object.values(peopleQuery({ city: 5, gender: 'man', new: true, filter: 'test' }))) expect(value).toMatch(/^(\d{1,9}|man|test)$/);
  });

  it('is said in the words of its chips', () => {
    expect(viewWords(view('city=5&gender=woman&new=1&unliked=1'), 'شیراز', fa)).toEqual(['شیراز', 'زن‌ها', 'تازه‌های این هفته', 'هنوز لایک نگرفته‌ها'].map((word, i) => (i === 0 ? word : viewWords(view(['gender=woman', 'new=1', 'unliked=1'][i - 1]!), null, fa)[0])));
    // A city whose name is not known yet is still a city.
    expect(viewWords(view('city=5'), null, t)).toEqual(['City']);
  });
});

describe('what is said of a person', () => {
  it('takes the panel’s language for a city and a plan, and leaves out what is not known', () => {
    expect(cityName({ en: 'Shiraz', fa: 'شیراز' }, 'fa')).toBe('شیراز');
    expect(cityName({ en: 'Shiraz' }, 'fa')).toBe('Shiraz');
    expect(cityName(null, 'fa')).toBeNull();
    expect(planName({ key: 'plus', names: { fa: 'پلاس', en: 'Plus' } }, 'fa')).toBe('پلاس');
    expect(planName({ key: 'plus' }, 'fa')).toBe('plus');
    expect(personFacts(person('aaaaaaaaaaaaa'), t)).toEqual(['age 29', 'Woman']);
    expect(personFacts({}, t)).toEqual([]);
  });

  it('writes what Iran paid in toman, every digit of it, and other money by its own sign', () => {
    expect(paidText({ micros: '1490000000000', currency: 'IRR' }, fa, 'fa')).toBe('۱۴۹٬۰۰۰\u00a0تومان');
    expect(paidText({ micros: '9990000', currency: 'EUR' }, t, 'en')).toBe('€9.99');
  });
});

describe('the search', () => {
  const run = async (typed: string, by: 'person' | 'device', handsets: boolean, answer: (q: string, by?: string) => unknown[] = () => []) => {
    resetPanel();
    const api = fakeApi({
      'POST /v1/admin/users/search': (call) => {
        const body = call.body as { q: string; by?: string };
        return { items: answer(body.q, body.by) };
      },
    });
    setFetchForTests(api.fetchFn);
    signInAs(adminWith(['users.read']));
    await searchPeople(typed, by, handsets);
    // Never in an address: what is typed may be somebody's phone.
    for (const call of api.calls) expect(`${call.path}${JSON.stringify(call.query)}`).toBe('/v1/admin/users/search{}');
    return api.calls.map((call) => call.body);
  };

  it('sends what was typed in the body, in the digits the server reads', async () => {
    expect(await run(' سارا ', 'person', true)).toEqual([{ q: 'سارا' }]);
    expect(await run('۰۹۱۲ ۱۱۱ ۲۲۳۳', 'person', true)).toEqual([{ q: '0912 111 2233' }]);
  });

  it('takes a very long number for a handset first, for a role that sees those, then for an order', async () => {
    const handset = '105424043695398946';
    expect(await run(handset, 'person', true, (_, by) => (by === 'device' ? [person('aaaaaaaaaaaaa')] : []))).toEqual([{ q: handset, by: 'device' }]);
    expect(await run(handset, 'person', true)).toEqual([{ q: handset, by: 'device' }, { q: handset }]);
    expect(await run(handset, 'person', false)).toEqual([{ q: handset }]);
    expect(await run('77', 'device', true)).toEqual([{ q: '77', by: 'device' }]);
  });
});
