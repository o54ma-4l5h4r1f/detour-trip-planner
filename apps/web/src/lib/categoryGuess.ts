import type { Category } from '@detour/shared';

/** Placeholder multilingual keyword heuristic; replaced by provider types later. First matching row wins. */
const RULES: ReadonlyArray<readonly [Category, RegExp]> = [
  ['stay', /(?<!\p{L})(hotel|otel|hostel|resort|villa|guest ?house|homestay|apart|inn|motel|lodge)(?!\p{L})|فندق|منتجع|penginapan/iu],
  ['transport', /(?<!\p{L})(airport|havaliman[ıi]|station|istasyon|gar|terminal|otogar|port|harbou?r|ferry|iskele|lapangan terbang|stesen|gare|a[eé]roport)(?!\p{L})|مطار|محطة|ميناء/iu],
  ['water', /(?<!\p{L})(waterfalls?|falls?|şelale|selale|air terjun|cascade|lake|göl|gölü|golu|tasik|river|nehir|dere|sungai|beach|plaj|pantai|plage|bay|koyu?|island|ada|adası|pulau|ile|île|hot spring|kaplıca|kaplica)(?!\p{L})|شلال|بحيرة|شاطئ|جزيرة/iu],
  ['cafe', /(?<!\p{L})(cafe|café|coffee|kahve\w*|kopi|kafe|coffee ?shop|tea|çay|bakery|fırın|patisserie|pastane|boulangerie|dessert)(?!\p{L})|قهوة|مقهى|كافيه/iu],
  ['food', /(?<!\p{L})(restaurant|restoran|lokanta|kebab|kebap|köfte|grill|pizza|burger|bistro|diner|eatery|food|warung|mamak|nasi|kedai makan|brasserie|steakhouse|sushi|ocakbaşı|restaurant)(?!\p{L})|مطعم|مطاعم/iu],
  ['culture', /(?<!\p{L})(mosque|masjid|cami\w*|müze\w*|muze\w*|museum|palace|saray\w*|castle|kale\w*|fort|church|kilise|cathedral|temple|tapınak|medina|ruins?|amphitheat(re|er)|monument|anıt|mausoleum|türbe|gallery|galeri|musée|mosquée|historic|tarihi)(?!\p{L})|مسجد|متحف|قصر|قلعة|جامع/iu],
  ['shopping', /(?<!\p{L})(mall|avm|alışveriş|shopping|souq|souk|bazaar|bazar|çarşı|carsi|market|pazar|pasar|outlet|plaza|boutique|marché)(?!\p{L})|سوق|مول|مركز تسوق/iu],
  ['viewpoint', /(?<!\p{L})(view ?point|viewpoint|lookout|observation|panorama|vista|tower|kule\w*|seyir|summit|peak|zirve|bukit|hill|tepe|belvedere)(?!\p{L})|إطلالة|برج/iu],
  ['activity', /(?<!\p{L})(ski|park|theme park|zoo|aquarium|spa|hamam|hammam|cable car|teleferik|gondola|kayak|diving|dive|snorkel|rafting|adventure|golf|stadium|stadyum|cinema|sinema|safari|water ?park|trampoline|karting|paragliding)(?!\p{L})|حمام|تلفريك/iu],
  ['nature', /(?<!\p{L})(national park|milli park|nature|tabiat|forest|orman|hutan|mountain|mount|dağ|dag|gunung|valley|vadi|canyon|kanyon|cave|mağara|magara|garden|bahçe|reserve|trail|trek|plateau|yayla|cliff)(?!\p{L})|جبل|غابة|وادي|حديقة/iu],
];

export function guessCategory(name: string, address?: string): Category {
  // Name is the strongest signal; only fall back to the address when the name says nothing.
  for (const text of [name, address ?? '']) {
    if (!text) continue;
    for (const [cat, re] of RULES) if (re.test(text)) return cat;
  }
  return 'other';
}
