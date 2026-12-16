// Fixed set of 20 Christmas & winter emoji icons selectable when joining a room.
// Each entry includes a short text fallback for devices that cannot render the emoji.
// Avatar accent colors are generated from a hash of each participant's username in the UI.
export const ICONS = [
  { id: 'santa', name: 'Santa', badge: '🎅', fallback: 'MRSANTA' },
  { id: 'mrs-claus', name: 'Mrs. Claus', badge: '🤶', fallback: 'MRSCLAUS' },
  { id: 'christmas-tree', name: 'Tree', badge: '🎄', fallback: 'TREE' },
  { id: 'snowman', name: 'Snowman', badge: '⛄', fallback: 'SNOW' },
  { id: 'snowflake', name: 'Snowflake', badge: '❄️', fallback: 'FLAKE' },
  { id: 'reindeer', name: 'Reindeer', badge: '🦌', fallback: 'REINDEER' },
  { id: 'elf', name: 'Elf', badge: '🧝', fallback: 'ELF' },
  { id: 'gift', name: 'Gift', badge: '🎁', fallback: 'GIFT' },
  { id: 'jingle-bell', name: 'Bell', badge: '🔔', fallback: 'JINGLE' },
  { id: 'star', name: 'Star', badge: '🌟', fallback: 'STAR' },
  { id: 'sleigh', name: 'Sleigh', badge: '🛷', fallback: 'SLED' },
  { id: 'cookie', name: 'Cookie', badge: '🍪', fallback: 'COOK' },
  { id: 'ribbon', name: 'Ribbon', badge: '🎀', fallback: 'BOW' },
  { id: 'angel', name: 'Angel', badge: '👼', fallback: 'ANGEL' },
  { id: 'penguin', name: 'Penguin', badge: '🐧', fallback: 'PENGUIN' },
];

export const ICON_MAP = Object.fromEntries(ICONS.map((icon) => [icon.id, icon]));
export const DEFAULT_ICON_ID = ICONS[0].id;
