import type { Localized } from './types';

/**
 * How the legal pages say who runs the app, where a section has a
 * `{operator}` paragraph: `named` (and `address`, when brand.json has one)
 * from `brand.legal`, or `none` while no name is written there.
 */
export interface OperatorTexts {
  named: string;
  address: string;
  none: string;
}

export const operatorTexts: Localized<OperatorTexts> = {
  en: {
    named: '{appName} and this website are run by {operator}.',
    address: 'Address: {address}',
    none: 'The name and address of whoever runs {appName} will be written here before this text comes into force.',
  },
  fa: {
    named: '{appName} و این وب‌سایت را {operator} اداره می‌کند.',
    address: 'نشانی: {address}',
    none: 'نام و نشانی کسی که {appName} را اداره می‌کند، پیش از اجرایی شدن این متن همین‌جا نوشته می‌شود.',
  },
  tr: {
    named: '{appName} uygulamasını ve bu web sitesini {operator} işletir.',
    address: 'Adres: {address}',
    none: '{appName} uygulamasını kimin işlettiği ve adresi, bu metin yürürlüğe girmeden önce burada yazacak.',
  },
};
