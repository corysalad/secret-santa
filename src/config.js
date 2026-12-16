// Resolves site text and icons. Precedence (lowest to highest):
// DEFAULT_TEXT, then santa.config.js text (loaded from .env), then runtime env overrides.
import userConfig from '../santa.config.js';
import { ICONS, ICON_MAP } from './icons.js';

export const DEFAULT_TEXT = {
  siteName: 'Secret Santa',
  revealKicker: '🎄 THE ELVES HAVE SPOKEN! 🎄',
  revealDone: 'Got It! (Keep It Secret)',
  wrongPin: 'Wrong secret PIN! Santa is watching.',
  groupNamePlaceholder: 'e.g. Family Christmas 2026',
  budgetPlaceholder: 'e.g. $25',
  roomCodePlaceholder: 'e.g. SNOW42',
  yourNamePlaceholder: 'e.g. Alex',
  createButton: 'Create Room & Get Invite Link',
  joinButton: 'Join Room',
  signupButton: 'Join Secret Santa',
  loginButton: 'Log In to My Profile'
};

const ENV_TEXT_KEYS = {
  SITE_NAME: 'siteName',
  REVEAL_KICKER: 'revealKicker',
  REVEAL_DONE: 'revealDone',
  WRONG_PIN: 'wrongPin',
  GROUP_NAME_PLACEHOLDER: 'groupNamePlaceholder',
  BUDGET_PLACEHOLDER: 'budgetPlaceholder',
  ROOM_CODE_PLACEHOLDER: 'roomCodePlaceholder',
  YOUR_NAME_PLACEHOLDER: 'yourNamePlaceholder',
  CREATE_BUTTON: 'createButton',
  JOIN_BUTTON: 'joinButton',
  SIGNUP_BUTTON: 'signupButton',
  LOGIN_BUTTON: 'loginButton'
};

export const ROOM_CODE_WORDS = ['SNOW', 'COCOA', 'ELF', 'SLEIGH', 'GIFT', 'MERRY', 'JOLLY', 'STAR'];

const cache = new Map();

export function getSiteConfig(env = {}) {
  const overrides = {};
  for (const [envKey, textKey] of Object.entries(ENV_TEXT_KEYS)) {
    const value = env[envKey];
    if (typeof value === 'string' && value.trim() !== '') {
      overrides[textKey] = value.trim();
    }
  }

  const key = JSON.stringify(overrides);
  if (cache.has(key)) return cache.get(key);

  const resolved = {
    icons: ICONS,
    iconMap: ICON_MAP,
    roomCodeWords: ROOM_CODE_WORDS,
    text: {
      ...DEFAULT_TEXT,
      ...(userConfig.text || {}),
      ...overrides
    }
  };
  cache.set(key, resolved);
  return resolved;
}
