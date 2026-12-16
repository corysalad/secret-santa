// Loads site text customization from .env (via dotenv) so personal info stays out of Git.
// Copy .env.example to .env and customize your values there.
import 'dotenv/config';

const envText = {
  siteName: process.env.SITE_NAME,
  revealKicker: process.env.REVEAL_KICKER,
  revealDone: process.env.REVEAL_DONE,
  wrongPin: process.env.WRONG_PIN,
  groupNamePlaceholder: process.env.GROUP_NAME_PLACEHOLDER,
  budgetPlaceholder: process.env.BUDGET_PLACEHOLDER,
  roomCodePlaceholder: process.env.ROOM_CODE_PLACEHOLDER,
  yourNamePlaceholder: process.env.YOUR_NAME_PLACEHOLDER,
  createButton: process.env.CREATE_BUTTON,
  joinButton: process.env.JOIN_BUTTON,
  signupButton: process.env.SIGNUP_BUTTON,
  loginButton: process.env.LOGIN_BUTTON
};

const text = Object.fromEntries(
  Object.entries(envText).filter(([, value]) => typeof value === 'string' && value.trim() !== '')
);

export default {
  // Optional Text Overrides loaded from .env. Unset keys fall back to DEFAULT_TEXT in src/config.js.
  text
};
