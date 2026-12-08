import { renderToStaticMarkup } from 'react-dom/server';
import type { PlacesProvider } from '@detour/providers';
import { afterEach, describe, expect, it } from 'vitest';
import { place } from '../engine/testkit';
import { photoService, setPlacesProvider } from '../services/photos';
import { PlaceThumb } from './PlaceThumb';

afterEach(() => setPlacesProvider(null));

describe('PlaceThumb', () => {
  it('falls back to the striped placeholder with the category icon when there is no photo', () => {
    const html = renderToStaticMarkup(<PlaceThumb place={place('a', 1, 1)} />);
    expect(html).toContain('class="ict ph"');
    expect(html).toContain('<svg');
    expect(html).not.toContain('<img');
    expect(html).toContain('data-photo="no"');
  });

  it('renders a lazy decorative cover image (icon kept behind it) once a photo is known', async () => {
    const p = {
      mock: false,
      details: async () => ({ photos: ['https://upload.wikimedia.org/a.jpg'] }),
      photoUrl: (r: string) => r,
    } as unknown as PlacesProvider;
    setPlacesProvider(p);
    await photoService.request(place('a', 1, 1), 120);
    const html = renderToStaticMarkup(<PlaceThumb place={place('a', 1, 1)} />);
    expect(html).toContain('<img src="https://upload.wikimedia.org/a.jpg" alt="" loading="lazy"');
    expect(html).toContain('<svg');
    expect(html).toContain('data-photo="yes"');
  });
});
