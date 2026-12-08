import { describe, expect, it } from 'vitest';
import { matchesQuery, normalize } from './search';

describe('normalize', () => {
  it('folds case and Latin diacritics, including Turkish', () => {
    expect(normalize('Çiçek ŞEHİR Ğüzel ılık')).toBe('cicek sehir guzel ilik');
    expect(normalize('Café')).toBe('cafe');
  });
  it('folds Arabic marks and letter variants', () => {
    expect(normalize('أَحمد')).toBe(normalize('احمد'));
    expect(normalize('مدرسة')).toBe(normalize('مدرسه'));
  });
});

describe('matchesQuery', () => {
  it('requires every token', () => {
    expect(matchesQuery('Blue Mosque, Sultanahmet', 'mosque sultan')).toBe(true);
    expect(matchesQuery('Blue Mosque', 'mosque park')).toBe(false);
  });
  it('matches Arabic and diacritic-free input', () => {
    expect(matchesQuery('مقهى الاختبار', 'الاختبار')).toBe(true);
    expect(matchesQuery('Çamlıca Hill', 'camlica')).toBe(true);
  });
  it('empty query matches everything', () => {
    expect(matchesQuery('x', '  ')).toBe(true);
  });
});
