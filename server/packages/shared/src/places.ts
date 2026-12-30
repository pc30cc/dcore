import type { Locale } from './localeBasics.js';

/**
 * Iran's provinces, in the order of the Persian alphabet: the first step of
 * choosing a city anywhere in the app and the panel. Their cities are
 * `server/places/iran.ts` (the API) and `assets/places/iran.txt` (the app).
 */
export interface Province extends Readonly<Record<Locale, string>> {
  /** Our own number, never given to another province: answers hold it. */
  readonly id: number;
  /** Its capital, among its own cities. */
  readonly capital: number;
}

export const provinces: readonly Province[] = [
  { id: 1, fa: 'آذربایجان شرقی', en: 'East Azerbaijan', tr: 'Doğu Azerbaycan', capital: 113646 },
  { id: 2, fa: 'آذربایجان غربی', en: 'West Azerbaijan', tr: 'Batı Azerbaycan', capital: 121801 },
  { id: 3, fa: 'اردبیل', en: 'Ardabil', tr: 'Erdebil', capital: 143083 },
  { id: 4, fa: 'اصفهان', en: 'Isfahan', tr: 'İsfahan', capital: 418863 },
  { id: 5, fa: 'البرز', en: 'Alborz', tr: 'Elburz', capital: 128747 },
  { id: 6, fa: 'ایلام', en: 'Ilam', tr: 'İlam', capital: 130802 },
  { id: 7, fa: 'بوشهر', en: 'Bushehr', tr: 'Buşehr', capital: 139817 },
  { id: 8, fa: 'تهران', en: 'Tehran', tr: 'Tahran', capital: 112931 },
  { id: 9, fa: 'چهارمحال و بختیاری', en: 'Chaharmahal and Bakhtiari', tr: 'Çaharmahal ve Bahtiyari', capital: 115770 },
  { id: 10, fa: 'خراسان جنوبی', en: 'South Khorasan', tr: 'Güney Horasan', capital: 140463 },
  { id: 11, fa: 'خراسان رضوی', en: 'Razavi Khorasan', tr: 'Razavi Horasan', capital: 124665 },
  { id: 12, fa: 'خراسان شمالی', en: 'North Khorasan', tr: 'Kuzey Horasan', capital: 140380 },
  { id: 13, fa: 'خوزستان', en: 'Khuzestan', tr: 'Huzistan', capital: 144448 },
  { id: 14, fa: 'زنجان', en: 'Zanjan', tr: 'Zencan', capital: 111453 },
  { id: 15, fa: 'سمنان', en: 'Semnan', tr: 'Simnan', capital: 116402 },
  { id: 16, fa: 'سیستان و بلوچستان', en: 'Sistan and Baluchestan', tr: 'Sistan ve Beluçistan', capital: 1159301 },
  { id: 17, fa: 'فارس', en: 'Fars', tr: 'Fars', capital: 115019 },
  { id: 18, fa: 'قزوین', en: 'Qazvin', tr: 'Kazvin', capital: 119505 },
  { id: 19, fa: 'قم', en: 'Qom', tr: 'Kum', capital: 119208 },
  { id: 20, fa: 'کردستان', en: 'Kurdistan', tr: 'Kürdistan', capital: 117574 },
  { id: 21, fa: 'کرمان', en: 'Kerman', tr: 'Kirman', capital: 128234 },
  { id: 22, fa: 'کرمانشاه', en: 'Kermanshah', tr: 'Kirmanşah', capital: 128226 },
  { id: 23, fa: 'کهگیلویه و بویراحمد', en: 'Kohgiluyeh and Boyer-Ahmad', tr: 'Kohgiluye ve Buyer Ahmed', capital: 66093 },
  { id: 24, fa: 'گلستان', en: 'Golestan', tr: 'Gülistan', capital: 132892 },
  { id: 25, fa: 'گیلان', en: 'Gilan', tr: 'Gilan', capital: 118743 },
  { id: 26, fa: 'لرستان', en: 'Lorestan', tr: 'Luristan', capital: 127349 },
  { id: 27, fa: 'مازندران', en: 'Mazandaran', tr: 'Mazenderan', capital: 116996 },
  { id: 28, fa: 'مرکزی', en: 'Markazi', tr: 'Merkezi', capital: 143127 },
  { id: 29, fa: 'هرمزگان', en: 'Hormozgan', tr: 'Hürmüzgan', capital: 141681 },
  { id: 30, fa: 'همدان', en: 'Hamadan', tr: 'Hemedan', capital: 132144 },
  { id: 31, fa: 'یزد', en: 'Yazd', tr: 'Yezd', capital: 111822 },
];

const provinceById = new Map(provinces.map((province) => [province.id, province]));

export function provinceOf(id: number): Province | null {
  return provinceById.get(id) ?? null;
}

/**
 * Where somebody is from, as an answer keeps it: a whole province or one
 * city (`p:4`, `c:112931`). The code is kept and the name is written when it
 * is shown, so a corrected name is right everywhere at once.
 */
export interface PlaceRef {
  readonly kind: 'province' | 'city';
  readonly id: number;
}

const PLACE = /^([pc]):([1-9][0-9]{0,9})$/;

/** What a code stands for; null when it is not one. Whether the place exists is the reader's to say. */
export function placeRefOf(code: string): PlaceRef | null {
  const match = PLACE.exec(code);
  if (!match) return null;
  return { kind: match[1] === 'p' ? 'province' : 'city', id: Number(match[2]) };
}

export function placeCodeOf(place: PlaceRef): string {
  return `${place.kind === 'province' ? 'p' : 'c'}:${place.id}`;
}
