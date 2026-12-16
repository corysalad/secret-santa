const state = {
  characters: [],
  characterMap: {},
  room: null,
  participants: [],
  lockStatus: { can_lock: false, reason: '' },
  maxExclusions: 3,
  me: null,
  token: null,
  selectedSignupChar: null,
  selectedLoginParticipantId: null,
  inspectedParticipantId: null,
  pendingReset: null, // { token, participant }
  wishlistOwnerKey: null
};

// Detects whether the current browser/device renders a given emoji glyph (vs missing/tofu).
const emojiSupportCache = new Map();
let tofuSignature = null;

function renderGlyphPixels(glyph) {
  const canvas = document.createElement('canvas');
  canvas.width = 24;
  canvas.height = 24;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = '18px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
  ctx.clearRect(0, 0, 24, 24);
  ctx.fillText(glyph, 12, 13);
  return ctx.getImageData(0, 0, 24, 24).data;
}

function pixelsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function supportsEmoji(emoji) {
  if (!emoji) return false;
  if (emojiSupportCache.has(emoji)) return emojiSupportCache.get(emoji);
  try {
    const data = renderGlyphPixels(emoji);
    if (!data) {
      emojiSupportCache.set(emoji, true);
      return true;
    }
    let hasVisiblePixels = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) {
        hasVisiblePixels = true;
        break;
      }
    }
    if (!hasVisiblePixels) {
      emojiSupportCache.set(emoji, false);
      return false;
    }
    if (tofuSignature === null) {
      tofuSignature = renderGlyphPixels('\uFFFD');
    }
    const supported = !pixelsEqual(data, tofuSignature);
    emojiSupportCache.set(emoji, supported);
    return supported;
  } catch {
    emojiSupportCache.set(emoji, true);
    return true;
  }
}

function fallbackTextFor(char) {
  if (char.fallback) return char.fallback;
  return (char.name || 'X')
    .split(/\s+/)
    .map((w) => w[0] || '')
    .join('')
    .slice(0, 4)
    .toUpperCase();
}

function emojiIconHtml(emoji, label, fallback, extraClass = 'emoji-icon--inline') {
  const ok = supportsEmoji(emoji);
  const content = ok ? emoji : fallback;
  const fallbackClass = ok ? '' : ' is-fallback';
  return `<span class="emoji-icon ${extraClass}${fallbackClass}" role="img" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}" data-emoji="${escapeHtml(emoji)}" data-fallback="${escapeHtml(fallback)}">${escapeHtml(content)}</span>`;
}

function upgradeStaticEmojiIcons() {
  for (const el of document.querySelectorAll('.emoji-icon[data-emoji][data-fallback]')) {
    const emoji = el.dataset.emoji;
    const fallback = el.dataset.fallback;
    if (!supportsEmoji(emoji)) {
      el.textContent = fallback;
      el.classList.add('is-fallback');
    }
  }
}

// Generates a deterministic, high-contrast HSL accent color from a username (FNV-1a hash)
function accentFromString(input) {
  const normalized = String(input || '').trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const unsigned = hash >>> 0;
  const h = unsigned % 360;
  const s = 60 + (((unsigned >>> 8) & 0xff) % 18); // 60%–77%
  const l = 32 + (((unsigned >>> 16) & 0xff) % 14); // 32%–45%
  return `hsl(${h} ${s}% ${l}%)`;
}

// Renders A Holiday Icon Tile With Scaled Christmas Emoji, Username+Icon Hashed Accent, And Text Fallback
// Pass accentSeed = null to render a neutral icon tile (used in the signup picker).
function avatarHtml(char, accentSeed = '') {
  const emoji = char.badge || '🎁';
  const fallback = fallbackTextFor(char);
  const ok = supportsEmoji(emoji);
  const content = ok ? emoji : fallback;
  const fallbackClass = ok ? '' : ' is-fallback';
  const fallbackScale = Math.max(0.14, Math.min(0.24, 1.05 / Math.max(fallback.length, 4))).toFixed(3);
  if (accentSeed === null) {
    const style = `--fallback-scale: ${fallbackScale}`;
    return `<span class="avatar avatar-emoji avatar-neutral emoji-icon${fallbackClass}" style="${style}" role="img" aria-label="${escapeHtml(char.name)}" title="${escapeHtml(char.name)}" data-emoji="${escapeHtml(emoji)}" data-fallback="${escapeHtml(fallback)}">${escapeHtml(content)}</span>`;
  }
  const trimmedSeed = String(accentSeed || '').trim().toLowerCase();
  const iconKey = char.id || char.name || '';
  const hashKey = trimmedSeed ? `${trimmedSeed}::${iconKey}` : iconKey;
  const accent = accentFromString(hashKey);
  const style = `--accent: ${escapeHtml(accent)}; --fallback-scale: ${fallbackScale}`;
  return `<span class="avatar avatar-emoji emoji-icon${fallbackClass}" style="${style}" role="img" aria-label="${escapeHtml(char.name)}" title="${escapeHtml(char.name)}" data-emoji="${escapeHtml(emoji)}" data-fallback="${escapeHtml(fallback)}">${escapeHtml(content)}</span>`;
}

// Fills Every [data-text] And [data-placeholder] Element From Site Text Config
function applySiteText(text) {
  for (const el of document.querySelectorAll('[data-text]')) {
    const value = text[el.dataset.text];
    if (value) el.textContent = value;
  }
  for (const el of document.querySelectorAll('[data-placeholder]')) {
    const value = text[el.dataset.placeholder];
    if (value) el.placeholder = value;
  }
  if (text.siteName) document.title = text.siteName;
}

const els = {
  toast: document.getElementById('toast'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  landingView: document.getElementById('landing-view'),
  createRoomCard: document.getElementById('create-room-card'),
  createRoomDisabledNotice: document.getElementById('create-room-disabled-notice'),
  roomView: document.getElementById('room-view'),
  createRoomForm: document.getElementById('create-room-form'),
  createRoomName: document.getElementById('create-room-name'),
  createRoomCode: document.getElementById('create-room-code'),
  createRoomBudget: document.getElementById('create-room-budget'),
  joinRoomForm: document.getElementById('join-room-form'),
  joinRoomCode: document.getElementById('join-room-code'),

  roomBanner: document.getElementById('room-banner'),
  roomStatusPill: document.getElementById('room-status-pill'),
  roomBudgetPill: document.getElementById('room-budget-pill'),
  roomTitle: document.getElementById('room-title'),
  copyInviteBtn: document.getElementById('copy-invite-btn'),
  refreshRoomBtn: document.getElementById('refresh-room-btn'),
  leaveRoomBtn: document.getElementById('leave-room-btn'),
  roomSettingsBtn: document.getElementById('room-settings-btn'),

  authCard: document.getElementById('auth-card'),
  firstUserAdminNotice: document.getElementById('first-user-admin-notice'),
  resetPinCard: document.getElementById('reset-pin-card'),
  resetPinSubtitle: document.getElementById('reset-pin-subtitle'),
  resetPinForm: document.getElementById('reset-pin-form'),
  resetPinInput: document.getElementById('reset-pin-input'),
  cancelResetPinBtn: document.getElementById('cancel-reset-pin-btn'),
  tabSignup: document.getElementById('tab-signup'),
  tabLogin: document.getElementById('tab-login'),
  signupForm: document.getElementById('signup-form'),
  signupName: document.getElementById('signup-name'),
  signupPin: document.getElementById('signup-pin'),
  signupCharGrid: document.getElementById('signup-character-grid'),
  signupWishlist: document.getElementById('signup-wishlist'),

  loginForm: document.getElementById('login-form'),
  loginParticipantList: document.getElementById('login-participant-list'),
  loginPin: document.getElementById('login-pin'),
  loginSubmitBtn: document.getElementById('login-submit-btn'),

  profileCard: document.getElementById('profile-card'),
  meAvatar: document.getElementById('me-avatar'),
  meName: document.getElementById('me-name'),
  meBadges: document.getElementById('me-badges'),
  meAdminBadge: document.getElementById('me-admin-badge'),
  logoutBtn: document.getElementById('logout-btn'),
  updateProfileForm: document.getElementById('update-profile-form'),
  meNudgeNotice: document.getElementById('me-nudge-notice'),
  meWishlistWarning: document.getElementById('me-wishlist-warning'),
  meWishlist: document.getElementById('me-wishlist'),
  saveWishlistBtn: document.getElementById('save-wishlist-btn'),

  drawStatusMessage: document.getElementById('draw-status-message'),
  drawBtn: document.getElementById('draw-btn'),
  drawHint: document.getElementById('draw-hint'),
  participantCount: document.getElementById('participant-count'),
  rosterExclusionHint: document.getElementById('roster-exclusion-hint'),
  participantsList: document.getElementById('participants-list'),
  roomFooter: document.getElementById('room-footer'),

  settingsDialog: document.getElementById('settings-dialog'),
  closeSettingsBtn: document.getElementById('close-settings-btn'),
  cancelSettingsBtn: document.getElementById('cancel-settings-btn'),
  adminSettingsForm: document.getElementById('admin-settings-form'),
  settingsRoomCode: document.getElementById('settings-room-code'),
  adminMinParticipants: document.getElementById('admin-min-participants'),
  adminMaxExclusions: document.getElementById('admin-max-exclusions'),
  settingsLockedNote: document.getElementById('settings-locked-note'),
  saveSettingsBtn: document.getElementById('save-settings-btn'),

  revealDialog: document.getElementById('reveal-dialog'),
  closeRevealBtn: document.getElementById('close-reveal-btn'),
  doneRevealBtn: document.getElementById('done-reveal-btn'),
  revealAvatar: document.getElementById('reveal-avatar'),
  revealName: document.getElementById('reveal-name'),
  revealWishlist: document.getElementById('reveal-wishlist'),
  nudgeWishlistBtn: document.getElementById('nudge-wishlist-btn')
};

const THEME_KEY = 'santa_theme';
const darkMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

function isDarkMode() {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'dark') return true;
  if (explicit === 'light') return false;
  return darkMediaQuery.matches;
}

function updateThemeToggle() {
  if (!els.themeToggleBtn) return;
  const dark = isDarkMode();
  els.themeToggleBtn.innerHTML = dark
    ? emojiIconHtml('☀️', 'Switch to light mode', 'LIGHT', 'emoji-icon--inline')
    : emojiIconHtml('🌙', 'Switch to dark mode', 'DARK', 'emoji-icon--inline');
  els.themeToggleBtn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  els.themeToggleBtn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  els.themeToggleBtn.setAttribute('aria-pressed', String(dark));
}

function toggleTheme() {
  const next = isDarkMode() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // ignore storage errors
  }
  updateThemeToggle();
}

let toastTimer = null;
function showToast(message, type = 'info') {
  els.toast.textContent = message;
  els.toast.className = `toast ${type}`;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 5000);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (state.token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${state.token}`;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function getSavedSession(roomCode) {
  try {
    const raw = localStorage.getItem(`santa_${roomCode}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(roomCode, participantId, token) {
  try {
    localStorage.setItem(
      `santa_${roomCode}`,
      JSON.stringify({ participantId, token })
    );
  } catch {
    // ignore storage quota errors
  }
}

function clearSession(roomCode) {
  try {
    localStorage.removeItem(`santa_${roomCode}`);
  } catch {
    // ignore
  }
}

function renderCharacterPicker(container, selectedId, onSelect) {
  container.innerHTML = '';
  for (const char of state.characters) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `char-option ${char.id === selectedId ? 'selected' : ''}`;
    btn.innerHTML = `
      ${avatarHtml(char, null)}
      <span>${escapeHtml(char.name)}</span>
    `;
    btn.addEventListener('click', () => {
      onSelect(char.id);
      renderCharacterPicker(container, char.id, onSelect);
    });
    container.appendChild(btn);
  }
}

function renderLoginParticipantList() {
  els.loginParticipantList.innerHTML = '';

  if (state.participants.length === 0) {
    state.selectedLoginParticipantId = null;
    els.loginParticipantList.innerHTML =
      '<div class="login-participant-empty">No participants yet — use the Sign Up tab to join first!</div>';
    els.loginPin.value = '';
    els.loginPin.disabled = true;
    els.loginPin.placeholder = 'Select your name first';
    els.loginSubmitBtn.disabled = true;
    return;
  }

  // Keep existing selection if still in room, otherwise clear
  if (!state.participants.some((p) => p.id === state.selectedLoginParticipantId)) {
    state.selectedLoginParticipantId = null;
  }

  const hasSelection = state.selectedLoginParticipantId !== null;
  els.loginPin.disabled = !hasSelection;
  els.loginPin.placeholder = hasSelection ? 'Enter your secret PIN' : 'Select your name first';
  if (!hasSelection) {
    els.loginPin.value = '';
  }
  els.loginSubmitBtn.disabled = !hasSelection;

  for (const p of state.participants) {
    const char = state.characterMap[p.character_id] || state.characters[0];
    const isSelected = state.selectedLoginParticipantId === p.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'radio';
    btn.setAttribute('aria-checked', String(isSelected));
    btn.className = `login-participant-btn ${isSelected ? 'selected' : ''}`;
    const adminPill = p.is_admin
      ? '<div class="participant-tags"><span class="pill pill-sm pill-admin">Admin</span></div>'
      : '';
    btn.innerHTML = `
      ${avatarHtml(char, p.name)}
      <div class="login-participant-meta">
        <span>${escapeHtml(p.name)}</span>
        ${adminPill}
      </div>
    `;
    btn.addEventListener('click', () => {
      state.selectedLoginParticipantId = p.id;
      renderLoginParticipantList();
      els.loginPin.focus();
    });
    els.loginParticipantList.appendChild(btn);
  }
}

function renderRoom() {
  const { room, participants, lockStatus, me } = state;
  if (!room) return;

  els.landingView.hidden = true;
  els.roomBanner.hidden = false;
  els.roomView.hidden = false;

  els.roomTitle.textContent = room.name;

  els.roomStatusPill.textContent =
    room.status === 'drawn' ? 'SECRET SANTAS DRAWN' : 'OPEN FOR SIGNUPS';
  els.roomStatusPill.className = `pill ${room.status === 'drawn' ? 'pill-drawn' : 'pill-open'}`;

  if (room.budget) {
    els.roomBudgetPill.textContent = `Budget: ${room.budget}`;
    els.roomBudgetPill.hidden = false;
  } else {
    els.roomBudgetPill.hidden = true;
  }

  // Reset PIN vs Auth vs Profile
  if (state.pendingReset) {
    els.resetPinCard.hidden = false;
    els.authCard.hidden = true;
    els.profileCard.hidden = true;
    els.resetPinSubtitle.textContent = `Choose a new secret PIN for ${state.pendingReset.participant.name}. This link can only be used once.`;
  } else if (me) {
    els.resetPinCard.hidden = true;
    els.authCard.hidden = true;
    els.profileCard.hidden = false;
    const char = state.characterMap[me.character_id] || state.characters[0];
    els.meAvatar.innerHTML = avatarHtml(char, me.name);
    els.meName.textContent = me.name;
    if (me.is_admin) {
      els.meAdminBadge.textContent = 'Admin';
      els.meAdminBadge.hidden = false;
      els.meBadges.hidden = false;
    } else {
      els.meAdminBadge.hidden = true;
      els.meBadges.hidden = true;
    }
    const ownerKey = `${room.code}:${me.id}`;
    if (state.wishlistOwnerKey !== ownerKey) {
      els.meWishlist.value = me.wishlist || '';
      state.wishlistOwnerKey = ownerKey;
    }
    updateSaveWishlistButton();
    const needsWishlist = room.status === 'drawn' && !(me.wishlist || '').trim();
    els.meNudgeNotice.hidden = !(needsWishlist && Boolean(me.wishlist_nudged_at));
    els.meWishlistWarning.hidden = !needsWishlist;
  } else {
    state.wishlistOwnerKey = null;
    els.resetPinCard.hidden = true;
    els.authCard.hidden = false;
    els.profileCard.hidden = true;
    els.firstUserAdminNotice.hidden = !(participants.length === 0 && room.status === 'open');
    renderCharacterPicker(els.signupCharGrid, state.selectedSignupChar, (id) => {
      state.selectedSignupChar = id;
    });
    renderLoginParticipantList();

    if (room.status === 'drawn') {
      els.tabSignup.disabled = true;
      switchAuthTab('login');
    } else {
      els.tabSignup.disabled = false;
    }
  }

  // Admin Draw / Reveal Card
  const admin = participants.find((p) => p.is_admin);
  const adminLabel = admin ? admin.name : 'the room admin';

  if (admin && !me?.is_admin) {
    els.roomFooter.textContent = me
      ? `Contact your room admin, ${admin.name}, if you have any questions or are running into a problem.`
      : `Contact your room admin, ${admin.name}, if you have any questions or have forgotten your PIN.`;
    els.roomFooter.hidden = false;
  } else {
    els.roomFooter.hidden = true;
  }

  if (room.status === 'drawn') {
    els.drawStatusMessage.textContent =
      'Secret Santas have been drawn! Log in to reveal your match and their wishlist.';
    els.drawBtn.hidden = false;
    els.drawBtn.textContent = 'REVEAL MY SECRET SANTA!';
    els.drawBtn.disabled = !me;
    els.drawHint.textContent = me
      ? 'Click to see who you are buying a gift for (only visible to you).'
      : 'Select your name under Returning User and enter your PIN to reveal your match.';
  } else if (me?.is_admin) {
    els.drawBtn.hidden = false;
    els.drawBtn.textContent = 'DRAW SECRET SANTAS!';
    if (lockStatus.can_lock) {
      els.drawStatusMessage.textContent =
        'You are the room admin. Draw Secret Santas whenever everyone has joined.';
      els.drawBtn.disabled = false;
      els.drawHint.textContent =
        'Drawing closes signups, assigns everyone a Secret Santa, and unlocks private wishlists for each match.';
    } else {
      if (lockStatus.blocked_names?.length) {
        const heading = (lockStatus.reason || '').split('\n')[0] || 'Too many exclusions for:';
        const items = lockStatus.blocked_names
          .map((name) => `<li>${escapeHtml(name)}</li>`)
          .join('');
        els.drawStatusMessage.innerHTML =
          `${escapeHtml(heading)}<ul class="blocked-names-list">${items}</ul>`;
      } else {
        els.drawStatusMessage.textContent =
          lockStatus.reason || 'Waiting for enough participants to draw Secret Santas.';
      }
      els.drawBtn.disabled = true;
      els.drawHint.textContent = 'Only you (the room admin) can draw Secret Santas.';
    }
  } else {
    els.drawBtn.hidden = true;
    els.drawBtn.disabled = true;
    if (participants.length === 0) {
      els.drawStatusMessage.textContent = 'No participants yet.';
      els.drawHint.textContent = 'Once everyone signs up, the room admin can draw Secret Santas here.';
    } else {
      els.drawStatusMessage.textContent = `Waiting for ${adminLabel} to draw.`;
      els.drawHint.textContent = me
        ? 'Once Secret Santas are drawn, come back here to reveal your match and their wishlist.'
        : 'Sign up while signups are open, or log in.';
    }
  }

  // Admin Room Settings button in room banner
  els.roomSettingsBtn.hidden = !me?.is_admin;
  if (!me?.is_admin && els.settingsDialog.open) {
    els.settingsDialog.close();
  }

  // Participants Roster (wishlists are intentionally NOT shown here — they stay private!)
  els.participantCount.textContent = String(participants.length);
  const myExcludedIds = me?.excluded_ids || [];
  if (me && room.status === 'open') {
    els.rosterExclusionHint.innerHTML =
      `<span class="roster-hint-line">Click ${emojiIconHtml('🚫', 'Exclude', 'EXCL')} next to anyone you don't want to draw (family and/or partners).</span>` +
      `<span class="roster-hint-line"><strong>Exclusions used: ${myExcludedIds.length} / ${state.maxExclusions}</strong></span>`;
    els.rosterExclusionHint.hidden = false;
  } else {
    els.rosterExclusionHint.hidden = true;
  }

  els.participantsList.innerHTML = '';

  for (const p of participants) {
    const char = state.characterMap[p.character_id] || state.characters[0];
    const li = document.createElement('li');
    li.className = `participant-item ${me && me.id === p.id ? 'is-me' : ''}`;

    const adminBadge = p.is_admin
      ? '<span class="pill pill-sm pill-admin">Admin</span>'
      : '';

    const isExcludedWithMe = Boolean(me && room.status === 'open' && myExcludedIds.includes(p.id));
    const excludedBadge = isExcludedWithMe
      ? '<span class="pill pill-sm pill-drawn">Excluded</span>'
      : '';

    const isInspected = Boolean(
      me?.is_admin && room.status === 'open' && state.inspectedParticipantId === p.id
    );

    const youBadge = me && me.id === p.id ? '<span class="pill pill-sm pill-open">YOU</span>' : '';
    const tagsHtml = `${youBadge}${adminBadge}${excludedBadge}`;

    li.innerHTML = `
      ${avatarHtml(char, p.name)}
      <div class="participant-meta">
        <div class="participant-name-row">
          <strong>${escapeHtml(p.name)}</strong>
        </div>
        ${tagsHtml ? `<div class="participant-tags">${tagsHtml}</div>` : ''}
      </div>
    `;

    if (isInspected) {
      const metaEl = li.querySelector('.participant-meta');
      const detail = document.createElement('div');
      detail.className = 'participant-exclusions-detail';
      const excludedPeople = (p.excluded_ids || [])
        .map((id) => participants.find((other) => other.id === id))
        .filter(Boolean);

      if (excludedPeople.length === 0) {
        detail.classList.add('muted');
        detail.textContent = 'No exclusions set.';
      } else {
        const label = document.createElement('span');
        label.className = 'exclusions-detail-label';
        label.textContent = `Excluded:`;
        detail.appendChild(label);

        const chips = document.createElement('div');
        chips.className = 'exclusion-chips';
        for (const target of excludedPeople) {
          const chip = document.createElement('span');
          chip.className = 'exclusion-chip';

          const nameSpan = document.createElement('span');
          nameSpan.textContent = target.name;
          chip.appendChild(nameSpan);

          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'exclusion-chip-remove';
          removeBtn.title = `Remove ${p.name}'s exclusion of ${target.name}`;
          removeBtn.setAttribute('aria-label', `Remove ${p.name}'s exclusion of ${target.name}`);
          removeBtn.textContent = '✕';
          removeBtn.addEventListener('click', () => handleAdminRemoveExclusion(p, target));
          chip.appendChild(removeBtn);

          chips.appendChild(chip);
        }
        detail.appendChild(chips);
      }
      metaEl.appendChild(detail);
    }

    // Per-participant action buttons (exclusion toggle when open; admin PIN reset & delete)
    if (me && p.id !== me.id) {
      const actions = document.createElement('div');
      actions.className = 'participant-actions';

      if (room.status === 'open') {
        const excludeBtn = document.createElement('button');
        excludeBtn.type = 'button';
        excludeBtn.className = `btn-icon ${isExcludedWithMe ? 'btn-icon--excluded' : ''}`;
        excludeBtn.setAttribute('aria-pressed', String(isExcludedWithMe));

        const myAtLimit = !isExcludedWithMe && myExcludedIds.length >= state.maxExclusions;

        if (isExcludedWithMe) {
          excludeBtn.title = `Remove exclusion for ${p.name}`;
          excludeBtn.setAttribute('aria-label', `Remove exclusion for ${p.name}`);
        } else if (myAtLimit) {
          excludeBtn.disabled = true;
          excludeBtn.title = `You've reached the max of ${state.maxExclusions} exclusions`;
          excludeBtn.setAttribute('aria-label', `Exclude limit reached`);
        } else {
          excludeBtn.title = `Exclude ${p.name} (you won't draw them)`;
          excludeBtn.setAttribute('aria-label', `Exclude ${p.name}`);
        }

        excludeBtn.innerHTML = emojiIconHtml('🚫', 'Exclude', 'EXCL', 'emoji-icon--inline');
        excludeBtn.addEventListener('click', () => handleToggleExclusion(p, isExcludedWithMe));
        actions.appendChild(excludeBtn);
      }

      if (me.is_admin) {
        if (room.status === 'open') {
          const inspectBtn = document.createElement('button');
          inspectBtn.type = 'button';
          inspectBtn.className = `btn-icon ${isInspected ? 'btn-icon--active' : ''}`;
          inspectBtn.setAttribute('aria-pressed', String(isInspected));
          inspectBtn.title = `View who ${p.name} has excluded`;
          inspectBtn.setAttribute('aria-label', `View who ${p.name} has excluded`);
          inspectBtn.innerHTML = emojiIconHtml('🔍', 'View exclusions', 'VIEW', 'emoji-icon--inline');
          inspectBtn.addEventListener('click', () => {
            state.inspectedParticipantId = isInspected ? null : p.id;
            renderRoom();
          });
          actions.appendChild(inspectBtn);
        }

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'btn-icon';
        resetBtn.title = `Copy one-time PIN reset link for ${p.name}`;
        resetBtn.setAttribute('aria-label', `Copy one-time PIN reset link for ${p.name}`);
        resetBtn.innerHTML = emojiIconHtml('🔑', 'Reset PIN', 'PIN', 'emoji-icon--inline');
        resetBtn.addEventListener('click', () => handleCreateResetLink(p));
        actions.appendChild(resetBtn);

        if (room.status === 'open') {
          const deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'btn-icon btn-icon--danger';
          deleteBtn.title = `Remove ${p.name}`;
          deleteBtn.setAttribute('aria-label', `Remove ${p.name}`);
          deleteBtn.innerHTML = emojiIconHtml('🗑️', 'Remove', 'DEL', 'emoji-icon--inline');
          deleteBtn.addEventListener('click', () => handleDeleteParticipant(p));
          actions.appendChild(deleteBtn);
        }
      }

      if (actions.childElementCount > 0) {
        li.appendChild(actions);
      }
    }

    els.participantsList.appendChild(li);
  }
}

async function handleToggleExclusion(participant, currentlyExcluded) {
  try {
    await api(`/api/rooms/${state.room.code}/exclusions/${participant.id}`, {
      method: currentlyExcluded ? 'DELETE' : 'POST'
    });
    await loadRoom(state.room.code);
    showToast(
      currentlyExcluded
        ? `Removed exclusion for ${participant.name}.`
        : `Excluded ${participant.name} — you won't draw them.`,
      'success'
    );
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleAdminRemoveExclusion(participant, excludedTarget) {
  try {
    await api(
      `/api/rooms/${state.room.code}/participants/${participant.id}/exclusions/${excludedTarget.id}`,
      { method: 'DELETE' }
    );
    await loadRoom(state.room.code);
    showToast(`Removed ${participant.name}'s exclusion of ${excludedTarget.name}.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleDeleteParticipant(participant) {
  const confirmed = window.confirm(
    `Remove ${participant.name} from this Secret Santa room? This cannot be undone.`
  );
  if (!confirmed) return;
  try {
    await api(`/api/rooms/${state.room.code}/participants/${participant.id}`, {
      method: 'DELETE'
    });
    await loadRoom(state.room.code);
    showToast(`Removed ${participant.name} from the room.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleCreateResetLink(participant) {
  try {
    const data = await api(
      `/api/rooms/${state.room.code}/participants/${participant.id}/reset-link`,
      { method: 'POST' }
    );
    const resetUrl = new URL(window.location.href);
    resetUrl.searchParams.set('room', state.room.code);
    resetUrl.searchParams.set('reset', data.token);
    const link = resetUrl.toString();

    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (copied) {
      showToast(
        `One-time PIN reset link for ${participant.name} copied to clipboard! (Valid 24h)`,
        'success'
      );
    } else {
      window.prompt(`Copy this one-time PIN reset link for ${participant.name} (valid 24h):`, link);
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function clearResetParamFromUrl() {
  const url = new URL(window.location.href);
  url.searchParams.delete('reset');
  window.history.replaceState({}, '', url.toString());
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function switchAuthTab(tab) {
  const isSignup = tab === 'signup';
  els.tabSignup.classList.toggle('active', isSignup);
  els.tabLogin.classList.toggle('active', !isSignup);
  els.tabSignup.setAttribute('aria-selected', String(isSignup));
  els.tabLogin.setAttribute('aria-selected', String(!isSignup));
  els.signupForm.hidden = !isSignup;
  els.loginForm.hidden = isSignup;
  if (!isSignup) {
    renderLoginParticipantList();
  }
}

async function loadRoom(code) {
  const cleanCode = code.trim().toUpperCase();
  const saved = getSavedSession(cleanCode);
  state.token = saved?.token || null;

  const data = await api(`/api/rooms/${encodeURIComponent(cleanCode)}`);
  state.room = data.room;
  state.participants = data.participants;
  state.lockStatus = data.lock_status || { can_lock: false, reason: '' };
  state.maxExclusions = data.room?.max_exclusions ?? data.max_exclusions ?? 3;

  if (data.me) {
    state.me = data.me;
  } else {
    state.token = null;
    state.me = null;
    if (saved) clearSession(cleanCode);
  }

  const url = new URL(window.location.href);
  url.searchParams.set('room', cleanCode);
  window.history.replaceState({}, '', url.toString());

  renderRoom();
}

let currentRevealedRecipient = null;

function updateNudgeButton(recipient) {
  const hasWishlist = Boolean((recipient?.wishlist || '').trim());
  if (!recipient || hasWishlist) {
    els.nudgeWishlistBtn.hidden = true;
    return;
  }
  els.nudgeWishlistBtn.hidden = false;
  if (recipient.wishlist_nudged_at) {
    els.nudgeWishlistBtn.disabled = true;
    els.nudgeWishlistBtn.textContent = 'Nudged! Reminder shown on their profile';
  } else {
    els.nudgeWishlistBtn.disabled = false;
    els.nudgeWishlistBtn.textContent = `Nudge ${recipient.name} to Add a Wishlist`;
  }
}

function showRevealModal(recipient) {
  currentRevealedRecipient = recipient;
  const char = state.characterMap[recipient.character_id] || state.characters[0];
  els.revealAvatar.innerHTML = avatarHtml(char, recipient.name);
  els.revealName.textContent = recipient.name;
  els.revealWishlist.textContent = recipient.wishlist
    ? recipient.wishlist
    : 'No wishlist provided yet — nudge them or surprise them!';
  updateNudgeButton(recipient);

  els.revealDialog.showModal();
}

function openSettingsModal() {
  if (!state.room || !state.me?.is_admin) return;
  const isOpen = state.room.status === 'open';
  els.settingsRoomCode.value = state.room.code;
  els.adminMinParticipants.value = String(state.room.min_participants ?? 3);
  els.adminMaxExclusions.value = String(state.room.max_exclusions ?? state.maxExclusions);
  els.adminMinParticipants.disabled = !isOpen;
  els.adminMaxExclusions.disabled = !isOpen;
  els.saveSettingsBtn.hidden = !isOpen;
  els.settingsLockedNote.hidden = isOpen;
  els.settingsDialog.showModal();
}

function isWishlistDirty() {
  if (!state.room || !state.me || els.profileCard.hidden) return false;
  return els.meWishlist.value.trim() !== (state.me.wishlist || '').trim();
}

function updateSaveWishlistButton() {
  if (!els.saveWishlistBtn) return;
  els.saveWishlistBtn.disabled = !isWishlistDirty();
}

async function saveWishlist() {
  const data = await api(`/api/rooms/${state.room.code}/me`, {
    method: 'PATCH',
    body: JSON.stringify({
      wishlist: els.meWishlist.value
    })
  });
  if (data.participant) {
    state.me = data.participant;
    els.meWishlist.value = data.participant.wishlist || '';
    state.wishlistOwnerKey = `${state.room.code}:${data.participant.id}`;
  }
  updateSaveWishlistButton();
}

async function confirmUnsavedWishlist() {
  if (!isWishlistDirty()) return true;
  const shouldSave = window.confirm(
    'You have unsaved changes to your wishlist.\n\nClick OK to save them before continuing, or Cancel to discard them.'
  );
  if (shouldSave) {
    try {
      await saveWishlist();
      showToast('Wishlist saved!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    }
  } else {
    state.wishlistOwnerKey = null;
  }
  return true;
}

// Event listeners
els.tabSignup.addEventListener('click', () => switchAuthTab('signup'));
els.tabLogin.addEventListener('click', () => switchAuthTab('login'));

els.createRoomForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { room } = await api('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({
        name: els.createRoomName.value,
        code: els.createRoomCode.value,
        budget: els.createRoomBudget.value
      })
    });
    els.createRoomForm.reset();
    await loadRoom(room.code);
    showToast(`Room ${room.code} created! Sign up first to become the room admin.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.joinRoomForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await loadRoom(els.joinRoomCode.value);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.copyInviteBtn.addEventListener('click', async () => {
  if (!state.room) return;
  const inviteUrl = new URL(window.location.origin + window.location.pathname);
  inviteUrl.searchParams.set('room', state.room.code);
  try {
    await navigator.clipboard.writeText(inviteUrl.toString());
    showToast('Invite link copied to clipboard! Send it to the group chat.', 'success');
  } catch {
    showToast(`Share this room code: ${state.room.code}`, 'info');
  }
});

els.refreshRoomBtn.addEventListener('click', async () => {
  if (!state.room) return;
  if (!(await confirmUnsavedWishlist())) return;
  try {
    state.wishlistOwnerKey = null;
    await loadRoom(state.room.code);
    showToast('Room refreshed!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.leaveRoomBtn.addEventListener('click', async () => {
  if (!(await confirmUnsavedWishlist())) return;
  state.room = null;
  state.participants = [];
  state.me = null;
  state.token = null;
  state.selectedLoginParticipantId = null;
  state.inspectedParticipantId = null;
  state.pendingReset = null;
  state.wishlistOwnerKey = null;
  currentRevealedRecipient = null;
  const url = new URL(window.location.href);
  url.searchParams.delete('room');
  url.searchParams.delete('reset');
  window.history.replaceState({}, '', url.toString());
  els.roomBanner.hidden = true;
  els.roomView.hidden = true;
  els.roomFooter.hidden = true;
  els.landingView.hidden = false;
});

els.signupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api(`/api/rooms/${state.room.code}/join`, {
      method: 'POST',
      body: JSON.stringify({
        name: els.signupName.value,
        pin: els.signupPin.value,
        character_id: state.selectedSignupChar,
        wishlist: els.signupWishlist.value
      })
    });
    saveSession(state.room.code, data.participant.id, data.token);
    els.signupForm.reset();
    await loadRoom(state.room.code);
    const adminNote = data.participant.is_admin ? ' You are the room admin!' : '';
    showToast(`Welcome, ${data.participant.name}!${adminNote}`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.selectedLoginParticipantId) {
    showToast('Please select your name from the list first.', 'error');
    return;
  }
  try {
    const data = await api(`/api/rooms/${state.room.code}/login`, {
      method: 'POST',
      body: JSON.stringify({
        participant_id: state.selectedLoginParticipantId,
        pin: els.loginPin.value
      })
    });
    saveSession(state.room.code, data.participant.id, data.token);
    els.loginForm.reset();
    state.selectedLoginParticipantId = null;
    await loadRoom(state.room.code);
    showToast(`Logged in as ${data.participant.name}!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.resetPinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.room || !state.pendingReset) return;
  try {
    const data = await api(`/api/rooms/${state.room.code}/reset-pin`, {
      method: 'POST',
      body: JSON.stringify({
        token: state.pendingReset.token,
        pin: els.resetPinInput.value
      })
    });
    saveSession(state.room.code, data.participant.id, data.token);
    state.pendingReset = null;
    els.resetPinForm.reset();
    clearResetParamFromUrl();
    await loadRoom(state.room.code);
    showToast(`PIN updated! You are now logged in as ${data.participant.name}.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.cancelResetPinBtn.addEventListener('click', () => {
  state.pendingReset = null;
  els.resetPinForm.reset();
  clearResetParamFromUrl();
  renderRoom();
});

els.logoutBtn.addEventListener('click', async () => {
  if (!(await confirmUnsavedWishlist())) return;
  if (state.room) {
    clearSession(state.room.code);
  }
  state.me = null;
  state.token = null;
  state.inspectedParticipantId = null;
  state.wishlistOwnerKey = null;
  currentRevealedRecipient = null;
  renderRoom();
});

els.meWishlist.addEventListener('input', updateSaveWishlistButton);

els.updateProfileForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!isWishlistDirty()) return;
  try {
    await saveWishlist();
    await loadRoom(state.room.code);
    showToast('Wishlist saved!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

window.addEventListener('beforeunload', (e) => {
  if (isWishlistDirty()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

els.roomSettingsBtn.addEventListener('click', openSettingsModal);
els.closeSettingsBtn.addEventListener('click', () => els.settingsDialog.close());
els.cancelSettingsBtn.addEventListener('click', () => els.settingsDialog.close());
els.settingsDialog.addEventListener('click', (e) => {
  if (e.target === els.settingsDialog) {
    els.settingsDialog.close();
  }
});

els.adminSettingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!state.room) return;
  try {
    await api(`/api/rooms/${state.room.code}/settings`, {
      method: 'PATCH',
      body: JSON.stringify({
        min_participants: Number(els.adminMinParticipants.value),
        max_exclusions: Number(els.adminMaxExclusions.value)
      })
    });
    els.settingsDialog.close();
    await loadRoom(state.room.code);
    showToast('Room settings updated!', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.drawBtn.addEventListener('click', async () => {
  try {
    let data;
    if (state.room.status === 'drawn') {
      data = await api(`/api/rooms/${state.room.code}/my-draw`, { method: 'GET' });
    } else {
      const confirmed = window.confirm(
        `Draw Secret Santas for "${state.room.name}" (${state.participants.length} participants)? Signups and exclusion changes will be permanently closed.`
      );
      if (!confirmed) return;
      data = await api(`/api/rooms/${state.room.code}/draw`, { method: 'POST' });
    }
    await loadRoom(state.room.code);
    if (data.recipient) {
      showRevealModal(data.recipient);
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
});

els.nudgeWishlistBtn.addEventListener('click', async () => {
  if (!state.room || !currentRevealedRecipient) return;
  els.nudgeWishlistBtn.disabled = true;
  try {
    const data = await api(`/api/rooms/${state.room.code}/my-draw/nudge`, { method: 'POST' });
    currentRevealedRecipient = {
      ...currentRevealedRecipient,
      wishlist_nudged_at: data.wishlist_nudged_at
    };
    updateNudgeButton(currentRevealedRecipient);
    showToast(`Sent an anonymous wishlist nudge to ${currentRevealedRecipient.name}!`, 'success');
  } catch (err) {
    els.nudgeWishlistBtn.disabled = false;
    showToast(err.message, 'error');
  }
});

els.closeRevealBtn.addEventListener('click', () => els.revealDialog.close());
els.doneRevealBtn.addEventListener('click', () => els.revealDialog.close());
els.revealDialog.addEventListener('click', (e) => {
  if (e.target === els.revealDialog) {
    els.revealDialog.close();
  }
});

async function init() {
  upgradeStaticEmojiIcons();
  updateThemeToggle();
  els.themeToggleBtn?.addEventListener('click', toggleTheme);
  darkMediaQuery.addEventListener('change', updateThemeToggle);

  try {
    const { characters, text, allowNewRooms } = await api('/api/config');
    applySiteText(text);
    if (allowNewRooms === false && els.createRoomCard) {
      els.createRoomDisabledNotice.hidden = false;
      for (const field of els.createRoomForm.querySelectorAll('.field')) {
        field.hidden = true;
      }
      for (const control of els.createRoomForm.querySelectorAll('input, button, select, textarea')) {
        control.disabled = true;
      }
    }
    state.characters = characters;
    state.selectedSignupChar = characters[0]?.id ?? null;
    state.characterMap = Object.fromEntries(characters.map((c) => [c.id, c]));

    const params = new URLSearchParams(window.location.search);
    const roomParam = params.get('room');
    const resetParam = params.get('reset');
    if (roomParam) {
      await loadRoom(roomParam);
      if (resetParam) {
        try {
          const check = await api(
            `/api/rooms/${encodeURIComponent(state.room.code)}/reset-pin?token=${encodeURIComponent(resetParam)}`
          );
          state.pendingReset = { token: resetParam, participant: check.participant };
          renderRoom();
          els.resetPinInput.focus();
        } catch (err) {
          clearResetParamFromUrl();
          showToast(err.message, 'error');
        }
      }
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

init();
