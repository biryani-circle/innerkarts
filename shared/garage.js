// Everything a driver can bolt on. Body paint is not an option: karts are always
// in their team's color, so friends and enemies stay easy to tell apart.
// The first entry of each list is the default.
export const PARTS = {
  hat: ['None', 'Crown', 'Top Hat', 'Party', 'Propeller', 'Chef', 'Viking', 'Cowboy', 'Pirate', 'Santa', 'Bunny', 'Cat',
    'Unicorn', 'Shark Fin', 'Mohawk', 'Halo', 'Cone', 'Duck', 'Cactus', 'Donut', 'Plunger', 'Alien', 'Mushroom', 'Burger',
    'Ice Cream', 'Headphones', 'Toilet', 'Poop', 'Banana', 'Chai', 'Chappal', 'Tinfoil', 'Cheese', 'Cheetah'],
  face: ['None', 'Moustache', 'Shades', 'Clown', 'Googly', 'Beard', 'Grin', 'Monocle', 'Pig', 'Tongue', 'Deal With It', 'Crying', 'Side Eye', 'Chad', 'Cheetah'],
  front: ['Classic', 'Bull Bar', 'Splitter', 'Shark', 'Plow', 'Horns', 'Hot Rod', 'Drill'],
  rear: ['None', 'Wing', 'Roll Cage', 'Jets', 'Shark Tail', 'Surfboard', 'Luggage', 'Wind-up Key'],
  sides: ['Pods', 'Bars', 'Skirts', 'Rockets', 'Angel Wings'],
  hood: ['Stripe', 'Twin', 'Checkers', 'Star', 'Flames', 'Bolt', 'Rainbow', 'Spots', 'Plain'],
  trim: ['Pearl', 'Black', 'Gold', 'Silver', 'Neon'],
  wheels: ['Racer', 'Off-road', 'Gold', 'Whitewall', 'Donut', 'Pizza', 'Smiley', 'Eyeball', 'Melon', 'Spiked', 'Rainbow', 'Cheese'],
  flag: ['None', 'Smiley', 'Cool', 'Silly', 'Skull', 'Heart', 'Checkered', 'India', 'USA', 'Brazil', 'Japan', 'France',
    'Germany', 'Italy', 'Nigeria', 'Sweden', 'Pride', 'Progress', 'Trans', 'Lesbian', 'Gay Men', 'Bi', 'Pan', 'Ace',
    'Non-binary', 'Stonks', 'Red Flag', 'Bruh'],
};
// The long lists, sorted into sections. Every option is in exactly one (the tests check it).
export const PART_GROUPS = {
  hat: {
    Classics: ['None', 'Crown', 'Top Hat', 'Party', 'Propeller', 'Chef', 'Viking', 'Cowboy', 'Pirate', 'Santa', 'Mohawk', 'Halo', 'Headphones'],
    Animals: ['Bunny', 'Cat', 'Unicorn', 'Shark Fin', 'Duck', 'Cheetah'],
    Food: ['Donut', 'Mushroom', 'Burger', 'Ice Cream', 'Banana', 'Chai', 'Cheese'],
    Silly: ['Cone', 'Cactus', 'Plunger', 'Alien', 'Toilet', 'Poop', 'Chappal', 'Tinfoil'],
  },
  face: {
    Classics: ['None', 'Moustache', 'Shades', 'Beard', 'Monocle'],
    Silly: ['Clown', 'Googly', 'Grin', 'Pig', 'Tongue', 'Cheetah'],
    Memes: ['Deal With It', 'Crying', 'Side Eye', 'Chad'],
  },
  wheels: {
    Racing: ['Racer', 'Off-road', 'Gold', 'Whitewall', 'Spiked', 'Rainbow'],
    Silly: ['Donut', 'Pizza', 'Smiley', 'Eyeball', 'Melon', 'Cheese'],
  },
  flag: {
    Fun: ['None', 'Smiley', 'Cool', 'Silly', 'Skull', 'Heart', 'Checkered', 'Stonks', 'Red Flag', 'Bruh'],
    Countries: ['India', 'USA', 'Brazil', 'Japan', 'France', 'Germany', 'Italy', 'Nigeria', 'Sweden'],
    Pride: ['Pride', 'Progress', 'Trans', 'Lesbian', 'Gay Men', 'Bi', 'Pan', 'Ace', 'Non-binary'],
  },
};
// name, what it is, and other words people may search for
export const SLOTS = {
  hat: ['Hats', 'Goes on top of the helmet', 'headgear driver'],
  face: ['Faces', 'Worn on the visor', 'mask glasses driver'],
  front: ['Front', 'The nose of the kart', 'bumper nose'],
  rear: ['Back', 'Bolted on behind the driver', 'rear spoiler tail'],
  sides: ['Sides', 'Along both sides of the kart', 'pods panels'],
  hood: ['Hood', 'The pattern on the bodywork', 'bonnet pattern paint stripes'],
  trim: ['Trim', 'The finish of the metal parts', 'metal color chrome'],
  wheels: ['Wheels', 'All four wheels', 'tires tyres rims'],
  flag: ['Flags', 'Flies from the back of the kart', 'banner'],
};
const DEFAULTS = Object.fromEntries(Object.entries(PARTS).map(([slot, list]) => [slot, list[0]]));

// Ready-made karts. Parts left out are the default.
const classics = {
  Classic: {},
  Rally: { front: 'Bull Bar', rear: 'Roll Cage', sides: 'Bars', wheels: 'Off-road' },
  Turbo: { front: 'Splitter', rear: 'Wing', sides: 'Skirts', hood: 'Twin', trim: 'Neon' },
  Shark: { hat: 'Shark Fin', front: 'Shark', rear: 'Shark Tail', hood: 'Plain', trim: 'Silver' },
  'Hot Rod': { face: 'Shades', front: 'Hot Rod', sides: 'Bars', hood: 'Flames', trim: 'Gold', wheels: 'Whitewall' },
  Royal: { hat: 'Crown', face: 'Monocle', front: 'Hot Rod', hood: 'Star', trim: 'Gold', wheels: 'Gold' },
  Pirate: { hat: 'Pirate', face: 'Beard', rear: 'Luggage', hood: 'Plain', trim: 'Black', flag: 'Skull' },
  Viking: { hat: 'Viking', face: 'Beard', front: 'Horns', sides: 'Bars', hood: 'Plain', wheels: 'Spiked' },
  Rocket: { hat: 'Alien', front: 'Splitter', rear: 'Jets', sides: 'Rockets', hood: 'Bolt', trim: 'Silver' },
  'Pizza Night': { hat: 'Chef', face: 'Moustache', rear: 'Luggage', hood: 'Checkers', wheels: 'Pizza', flag: 'Italy' },
  Birthday: { hat: 'Party', face: 'Clown', rear: 'Wind-up Key', hood: 'Star', wheels: 'Donut', flag: 'Smiley' },
  'Donut Shop': { hat: 'Donut', face: 'Grin', sides: 'Skirts', hood: 'Twin', wheels: 'Donut', flag: 'Heart' },
  Unicorn: { hat: 'Unicorn', sides: 'Angel Wings', hood: 'Star', trim: 'Neon', wheels: 'Whitewall', flag: 'Heart' },
  Angel: { hat: 'Halo', sides: 'Angel Wings', hood: 'Plain', trim: 'Gold', wheels: 'Gold' },
  Cowboy: { hat: 'Cowboy', face: 'Moustache', front: 'Horns', rear: 'Luggage', trim: 'Black', wheels: 'Off-road' },
  Beach: { hat: 'Duck', face: 'Shades', rear: 'Surfboard', hood: 'Twin', wheels: 'Melon', flag: 'Brazil' },
  'Road Works': { hat: 'Cone', front: 'Plow', rear: 'Roll Cage', sides: 'Bars', hood: 'Checkers', wheels: 'Off-road' },
  Santa: { hat: 'Santa', face: 'Beard', front: 'Horns', rear: 'Luggage', hood: 'Plain', trim: 'Gold' },
  Punk: { hat: 'Mohawk', face: 'Tongue', front: 'Bull Bar', hood: 'Bolt', trim: 'Black', wheels: 'Spiked', flag: 'Skull' },
  Driller: { hat: 'Propeller', face: 'Googly', front: 'Drill', rear: 'Jets', sides: 'Bars', trim: 'Gold', wheels: 'Spiked' },
  Toy: { hat: 'Propeller', face: 'Clown', rear: 'Wind-up Key', hood: 'Star', wheels: 'Smiley', flag: 'Silly' },
  'Mad Eye': { hat: 'Alien', face: 'Googly', front: 'Shark', rear: 'Wing', hood: 'Bolt', wheels: 'Eyeball' },
  'Bunny Hop': { hat: 'Bunny', face: 'Pig', rear: 'Wing', sides: 'Skirts', hood: 'Twin', wheels: 'Melon', flag: 'Heart' },
  'Cool Cat': { hat: 'Cat', face: 'Shades', front: 'Splitter', rear: 'Wing', hood: 'Flames', trim: 'Black', flag: 'Cool' },
  Burger: { hat: 'Burger', face: 'Grin', front: 'Hot Rod', hood: 'Checkers', wheels: 'Whitewall', flag: 'USA' },
  Desert: { hat: 'Cactus', face: 'Moustache', front: 'Bull Bar', rear: 'Roll Cage', sides: 'Bars', wheels: 'Off-road' },
  Plumber: { hat: 'Plunger', face: 'Moustache', rear: 'Jets', trim: 'Silver' },
  Mushroom: { hat: 'Mushroom', face: 'Googly', rear: 'Wind-up Key', hood: 'Star', wheels: 'Smiley' },
  Gelato: { hat: 'Ice Cream', face: 'Tongue', rear: 'Surfboard', hood: 'Twin', wheels: 'Donut', flag: 'Italy' },
  DJ: { hat: 'Headphones', face: 'Shades', front: 'Splitter', rear: 'Wing', sides: 'Skirts', hood: 'Bolt', trim: 'Neon', wheels: 'Gold' },
};
const memes = {
  'Khel Khatam': { hat: 'Chappal', face: 'Deal With It', front: 'Horns', rear: 'Jets', hood: 'Flames', trim: 'Black', wheels: 'Spiked', flag: 'Skull' },
  Skibidi: { hat: 'Toilet', face: 'Grin', front: 'Splitter', rear: 'Jets', hood: 'Twin', trim: 'Silver' },
  Stonks: { hat: 'Top Hat', face: 'Deal With It', front: 'Hot Rod', hood: 'Star', trim: 'Gold', wheels: 'Gold', flag: 'Stonks' },
  Sigma: { face: 'Chad', front: 'Hot Rod', rear: 'Wing', sides: 'Skirts', hood: 'Plain', trim: 'Black', wheels: 'Spiked', flag: 'Bruh' },
  'Red Flag': { hat: 'Party', face: 'Clown', rear: 'Wind-up Key', hood: 'Star', wheels: 'Smiley', flag: 'Red Flag' },
  'Emotional Damage': { hat: 'Cone', face: 'Crying', front: 'Plow', rear: 'Luggage', hood: 'Bolt', trim: 'Black', flag: 'Bruh' },
  'Down Bad': { hat: 'Headphones', face: 'Crying', sides: 'Angel Wings', wheels: 'Donut', flag: 'Heart' },
  'Side Eye': { hat: 'Cat', face: 'Side Eye', rear: 'Wing', hood: 'Twin', wheels: 'Eyeball', flag: 'Bruh' },
  Delulu: { hat: 'Unicorn', face: 'Googly', rear: 'Wind-up Key', sides: 'Angel Wings', hood: 'Star', wheels: 'Donut', flag: 'Heart' },
  Bakwaas: { hat: 'Poop', face: 'Tongue', front: 'Plow', rear: 'Jets', hood: 'Checkers', wheels: 'Pizza', flag: 'Silly' },
  'Chai Break': { hat: 'Chai', face: 'Moustache', rear: 'Luggage', trim: 'Gold', wheels: 'Whitewall', flag: 'India' },
  Jugaad: { hat: 'Plunger', face: 'Moustache', front: 'Bull Bar', rear: 'Wind-up Key', sides: 'Rockets', hood: 'Checkers', wheels: 'Pizza', flag: 'India' },
  'Going Bananas': { hat: 'Banana', face: 'Googly', rear: 'Surfboard', sides: 'Skirts', hood: 'Bolt', trim: 'Gold', wheels: 'Smiley' },
  Cheese: { hat: 'Cheese', face: 'Grin', front: 'Plow', rear: 'Wind-up Key', hood: 'Twin', trim: 'Gold', wheels: 'Cheese', flag: 'Smiley' },
  Cheetah: { hat: 'Cheetah', face: 'Cheetah', front: 'Splitter', rear: 'Jets', sides: 'Skirts', hood: 'Spots', trim: 'Gold', wheels: 'Gold' },
  'Trust No One': { hat: 'Tinfoil', face: 'Side Eye', rear: 'Roll Cage', sides: 'Bars', hood: 'Plain', trim: 'Silver', wheels: 'Eyeball' },
};
const pride = {
  Pride: { hat: 'Crown', face: 'Shades', rear: 'Wing', hood: 'Rainbow', wheels: 'Rainbow', flag: 'Pride' },
  Progress: { hat: 'Mohawk', front: 'Splitter', rear: 'Jets', hood: 'Rainbow', trim: 'Black', wheels: 'Rainbow', flag: 'Progress' },
  'Trans Pride': { hat: 'Cat', face: 'Shades', sides: 'Angel Wings', hood: 'Star', wheels: 'Whitewall', flag: 'Trans' },
  'Rainbow Unicorn': { hat: 'Unicorn', rear: 'Shark Tail', sides: 'Angel Wings', hood: 'Rainbow', wheels: 'Rainbow', flag: 'Pride' },
};
export const PRESET_GROUPS = { Memes: memes, Pride: pride, Classics: classics };
// Classic stays first
export const PRESETS = { ...classics, ...memes, ...pride };
export const presetLook = (name) => cleanLook(PRESETS[name]);

// Everything in the garage that matches all the words typed, by name, kind or section.
// Names that start with the words come first within their kind.
const plain = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function searchGarage(query) {
  const words = plain(query).split(' ').filter(Boolean), found = [];
  if (!words.length) return found;
  const add = (slot, name, about) => {
    const text = ' ' + plain(`${name} ${about}`);
    if (words.every((w) => text.includes(' ' + w))) found.push({ slot, name, first: plain(name).startsWith(words.join(' ')) });
  };
  for (const [group, karts] of Object.entries(PRESET_GROUPS)) for (const name of Object.keys(karts)) add('preset', name, `presets ready made karts ${group}`);
  for (const [slot, list] of Object.entries(PARTS)) {
    const [title, , more] = SLOTS[slot];
    for (const name of list) {
      const group = Object.entries(PART_GROUPS[slot] ?? {}).find(([, names]) => names.includes(name))?.[0] ?? '';
      add(slot, name, `${title} ${slot} ${more} ${group}`);
    }
  }
  return found.sort((a, b) => b.first - a.first);
}

export const EMOTES = [
  ['💀', 'Khel khatam!'],
  ['🤝', "It's done bro"],
  ['🤡', 'Skill issue'],
  ['😭', 'Ro mat bhai'],
  ['👋', 'Tata bye bye'],
  ['🤨', 'Kya bhai?!'],
  ['😮‍💨', 'Bach gaya!'],
  ['🏃', 'Jaldi jaldi!'],
  ['😎', 'Too easy'],
  ['😅', 'Oops, sorry!'],
  ['🚩', 'Help!'],
  ['🏆', 'GG!'],
];
// The number row, left to right
export const EMOTE_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='];
export const EMOTE_MS = 2500;
export const DECAL_SIZE = 48;
const pixelLength = (DECAL_SIZE * DECAL_SIZE * 4 * 4) / 3;

// Only a fixed square of RGBA pixels can cross the wire. Clients never fetch
// arbitrary URLs or open other players' source files.
export function cleanLook(input) {
  const image = input?.image, look = {};
  for (const [slot, list] of Object.entries(PARTS)) look[slot] = list.includes(input?.[slot]) ? input[slot] : DEFAULTS[slot];
  look.mode = input?.mode === 'wrap' ? 'wrap' : 'sticker';
  look.image = typeof image === 'string' && image.length === pixelLength && /^[A-Za-z0-9+/]+$/.test(image) ? image : '';
  return look;
}
