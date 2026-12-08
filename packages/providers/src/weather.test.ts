import { describe, expect, it } from 'vitest';
import { codeFromNormal, computeNormals } from './weather';

describe('normals maths', () => {
  it('averages a +-3 day window across years', () => {
    const time = ['2023-06-10', '2024-06-12', '2024-06-20'];
    const n = computeNormals({
      time,
      temperature_2m_max: [10, 20, 99],
      temperature_2m_min: [0, 10, 99],
      precipitation_sum: [0, 4, 99],
    });
    expect(n['06-11']).toEqual([15, 5, 2, 0.5]);
    expect(n['06-20']![0]).toBe(99);
    expect(n['03-01']).toBeUndefined();
  });
  it('derives codes from precipitation', () => {
    expect(codeFromNormal(25, 0.1, 0.02)).toBe(1);
    expect(codeFromNormal(25, 2, 0.3)).toBe(3);
    expect(codeFromNormal(15, 6, 0.6)).toBe(63);
    expect(codeFromNormal(-3, 2, 0.3)).toBe(71);
  });
});
