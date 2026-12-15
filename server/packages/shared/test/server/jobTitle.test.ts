import { describe, expect, it } from 'vitest';
import { JOB_TITLE_MIN_LETTERS, jobTitleProblem } from '../../src/server/index.js';

const incomplete = (text: string) => expect(jobTitleProblem(text), text).toBe('job_incomplete');
const complete = (text: string) => expect(jobTitleProblem(text), text).toBeNull();

describe('a job title', () => {
  it(`needs at least ${JOB_TITLE_MIN_LETTERS} letters`, () => {
    for (const text of ['', 'x', 'X.', '7', '123', '1-2', 'ب', '-- . --', '۱۲۳']) incomplete(text);
    for (const text of ['QA', 'AI', 'ok', 'وب', 'Ön']) complete(text);
  });

  it('is refused when it is only a form of address, in any case and with its dot', () => {
    for (const text of ['Mr', 'mr.', 'MRS', 'Ms', 'Dr.', 'Dr', 'Mr. Dr.']) incomplete(text);
    for (const text of ['آقا', 'خانم', 'آقای', 'آقاي', 'خانم.']) incomplete(text);
    for (const text of ['Bay', 'bayan', 'BAYAN', 'Bay.']) incomplete(text);
  });

  it('is refused when it ends with a word that waits for another', () => {
    for (const text of ['Engineer at', 'Head of', 'Manager in', 'Designer for', 'Writer and', 'Owner of the', 'Teacher at the', 'Nurse, and']) incomplete(text);
    for (const text of ['کارمند در', 'طراح و', 'مدیر فروش از', 'مشاور به', 'برنامه\u200cنویس با', 'معلم در.']) incomplete(text);
    for (const text of ['Mühendis ve', 'Öğretmen İLE', 'Satış ve']) incomplete(text);
  });

  it('takes ordinary titles in English, Persian and Turkish', () => {
    for (const text of ['Software engineer', 'Head of design', 'Doctor', 'Dr. of medicine at Mayo', 'Nurse', 'Barista', 'Chief Product Officer', 'Mr Fix-it repairs', 'Dentist (DDS)', 'Bay Area realtor', 'Mrs Doubtfire fan club', 'Designer at Studio 9']) complete(text);
    for (const text of ['مهندس نرم\u200cافزار', 'پزشک', 'معلم ریاضی', 'مدیر فروش در تهران', 'دانشجوی کارشناسی', 'خانه\u200cدار', 'آقای خانه', 'برنامه\u200cنویس']) complete(text);
    for (const text of ['Yazılım mühendisi', 'Öğretmen', 'Satış ve pazarlama müdürü', 'Hemşire', 'İnşaat mühendisi ile ilgili']) complete(text);
  });

  it('reads a word inside a longer one as that word, not as a dangling one', () => {
    for (const text of ['Designer Inc', 'Theatre', 'Andes guide', 'Founder of Atom', 'Bayan kuaförü', 'کارمند دربار', 'مدیر بانک']) complete(text);
  });
});
