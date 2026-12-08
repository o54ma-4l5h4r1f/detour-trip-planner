import { describe, expect, it } from 'vitest';
import { guessCategory } from './categoryGuess';

describe('guessCategory', () => {
  it.each([
    ['Hotel Sultan', 'stay'],
    ['Istanbul Airport', 'transport'],
    ['Chiling waterfalls', 'water'],
    ['Pantai Cenang', 'water'],
    ['Kopi Tiam', 'cafe'],
    ['مقهى الشرق', 'cafe'],
    ['مطعم الأمير', 'food'],
    ['Köfteci Lokanta', 'food'],
    ['Ulu Cami', 'culture'],
    ['Anadolu Medeniyetleri Müzesi', 'culture'],
    ['Grand Bazaar', 'shopping'],
    ['Forum AVM', 'shopping'],
    ['Galata Kulesi', 'viewpoint'],
    ['Uludag Ski Center', 'activity'],
    ['Zzz Unknown', 'other'],
  ])('%s -> %s', (name, cat) => {
    expect(guessCategory(name)).toBe(cat);
  });
  it('falls back to address', () => {
    expect(guessCategory('Foo', 'Bar Beach Road')).toBe('water');
  });
});
