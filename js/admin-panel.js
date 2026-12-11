
// admin-panel.js -- Posts/deletes news and albums via the real backend API.
// UPDATED: friendlier error messages, including when the backend server
// itself is unreachable (not running, wrong port, etc.)

// Browsers silently increment/decrement a focused number input's value on
// mouse wheel scroll (e.g. the CPD event fee fields) -- surprising and easy
// to trigger by accident while just scrolling the page. Blurring the input
// the instant a wheel event arrives stops the browser applying that change,
// while still letting the scroll itself continue normally.
document.addEventListener('wheel', function () {
  const active = document.activeElement;

  if (active && active.tagName === 'INPUT' && active.type === 'number') {
    active.blur();
  }
}, { passive: true });

// All the search filters on this page already run live on every keystroke
// (see each 'input' listener below), so the mobile keyboard's dedicated
// Search/Go key has nothing left to submit. Without a <form> to submit,
// some mobile browsers leave that key doing nothing, which reads as "the
// search button doesn't work". Blurring on Enter dismisses the keyboard,
// giving that key a visible, expected effect on every device.
document.addEventListener('keydown', function (event) {
  const active = document.activeElement;

  if (
    event.key === 'Enter' &&
    active &&
    active.tagName === 'INPUT' &&
    active.type === 'search'
  ) {
    event.preventDefault();
    active.blur();
  }
});

// Client-side photo compression -- album and news photo uploads only.
// Downscales to a max dimension and re-encodes as JPEG at high quality
// (similar target to Facebook's upload pipeline) so large camera photos
// upload faster without a visible quality loss. Profile pictures and bank
// slip uploads (join form, event registration) intentionally skip this.
const PHOTO_COMPRESSION = { maxDimension: 2048, quality: 0.85, skipUnderBytes: 300 * 1024 };

function compressImageFile(file, opts) {
  opts = opts || PHOTO_COMPRESSION;
  if (!file.type || !file.type.startsWith('image/') || file.type === 'image/gif') {
    return Promise.resolve(file);
  }
  if (file.size <= opts.skipUnderBytes) {
    return Promise.resolve(file);
  }
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(objectUrl);
      let width = img.naturalWidth;
      let height = img.naturalHeight;
      const longestSide = Math.max(width, height);
      if (longestSide > opts.maxDimension) {
        const scale = opts.maxDimension / longestSide;
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      canvas.toBlob(function (blob) {
        if (!blob || blob.size >= file.size) {
          resolve(file);
          return;
        }
        const newName = outputType === 'image/jpeg'
            ? file.name.replace(/\.[^.]+$/, '') + '.jpg'
            : file.name;
        resolve(new File([blob], newName, { type: outputType, lastModified: Date.now() }));
      }, outputType, opts.quality);
    };
    img.onerror = function () {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

function compressImageFiles(files) {
  return Promise.all(files.map((file) => compressImageFile(file)));
}

// Quill embeds pasted/inserted images as base64 data URIs directly in the
// content HTML. Rather than saving that bloat straight into the news body,
// this pulls each one out as a real (compressed) file -- to be uploaded
// alongside the cover photo/gallery on Publish -- and swaps its src for a
// placeholder token the backend replaces with the uploaded file's real URL.
// Images that are already a real URL (editing an existing article) are left
// untouched, so this only ever processes newly added images.
async function extractContentImages(html) {
  const container = document.createElement('div');
  container.innerHTML = html;
  const imgs = Array.from(container.querySelectorAll('img[src^="data:"]'));
  const files = [];

  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    try {
      const blob = await (await fetch(img.src)).blob();
      const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
      const file = new File([blob], 'content-image-' + i + '.' + ext, { type: blob.type });
      files.push(await compressImageFile(file));
      img.setAttribute('src', '__CONTENT_IMG_' + i + '__');
    } catch (e) {
      console.error('Could not process an embedded image, leaving it as-is:', e);
    }
  }

  return { html: container.innerHTML, files };
}

// Generic "are you sure?" modal used in place of the browser's built-in
// confirm() throughout the admin panel (News/Gallery/Queries deletes,
// closing event registration, etc). Resolves true/false instead of
// blocking the main thread the way window.confirm() does.
function showSimpleConfirm(options) {
  options = options || {};

  return new Promise(function (resolve) {
    const modal = document.getElementById('admin-simple-confirm-modal');

    if (!modal) {
      resolve(window.confirm(options.message || 'Are you sure?'));
      return;
    }

    const titleEl = document.getElementById('admin-simple-confirm-title');
    const messageEl = document.getElementById('admin-simple-confirm-message');
    const cancelBtn = document.getElementById('cancel-admin-simple-confirm');
    const confirmBtn = document.getElementById('confirm-admin-simple-confirm');
    const backdrop = modal.querySelector('.admin-confirm-backdrop');

    titleEl.textContent = options.title || 'Confirm';
    messageEl.textContent = options.message || 'Are you sure?';
    confirmBtn.textContent = options.confirmText || 'Confirm';
    confirmBtn.className = 'btn ' + (options.danger === false ? 'btn-primary' : 'btn-danger');

    function cleanup(result) {
      modal.hidden = true;
      cancelBtn.removeEventListener('click', onCancel);
      confirmBtn.removeEventListener('click', onConfirm);
      backdrop.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKeydown);
      resolve(result);
    }

    function onCancel() { cleanup(false); }
    function onConfirm() { cleanup(true); }
    function onKeydown(event) {
      if (event.key === 'Escape') cleanup(false);
    }

    cancelBtn.addEventListener('click', onCancel);
    confirmBtn.addEventListener('click', onConfirm);
    backdrop.addEventListener('click', onCancel);
    document.addEventListener('keydown', onKeydown);

    modal.hidden = false;
    confirmBtn.focus();
  });
}

// Prompts the admin for a required rejection reason when rejecting an event
// registration. Resolves the trimmed reason, or null if cancelled.
function showEventRegistrationRejectPrompt() {
  return new Promise(function (resolve) {
    const modal = document.getElementById('event-registration-reject-modal');

    if (!modal) {
      const reason = window.prompt('Please provide a rejection reason:');
      resolve(reason && reason.trim() ? reason.trim() : null);
      return;
    }

    const reasonInput = document.getElementById('event-registration-reject-reason');
    const reasonError = document.getElementById('event-registration-reject-reason-error');
    const cancelBtn = document.getElementById('cancel-event-registration-reject');
    const confirmBtn = document.getElementById('confirm-event-registration-reject');
    const backdrop = modal.querySelector('.admin-confirm-backdrop');

    reasonInput.value = '';
    reasonError.textContent = '';
    reasonError.classList.remove('is-visible');
    reasonInput.classList.remove('input-error');

    function cleanup(result) {
      modal.hidden = true;
      cancelBtn.removeEventListener('click', onCancel);
      confirmBtn.removeEventListener('click', onConfirm);
      backdrop.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKeydown);
      resolve(result);
    }

    function onCancel() { cleanup(null); }

    function onConfirm() {
      const reason = reasonInput.value.trim();

      if (!reason) {
        reasonError.textContent = 'A rejection reason is required.';
        reasonError.classList.add('is-visible');
        reasonInput.classList.add('input-error');
        reasonInput.focus();
        return;
      }

      cleanup(reason);
    }

    function onKeydown(event) {
      if (event.key === 'Escape') cleanup(null);
    }

    cancelBtn.addEventListener('click', onCancel);
    confirmBtn.addEventListener('click', onConfirm);
    backdrop.addEventListener('click', onCancel);
    document.addEventListener('keydown', onKeydown);

    modal.hidden = false;
    reasonInput.focus();
  });
}

// Wires a Quill rich-text editor to a hidden textarea so the rest of the
// code (reads, validation, form.reset()) keeps working against a plain
// textarea value, unaware the field is backed by a WYSIWYG editor.
function createRichTextEditor(editorId, textareaId, options) {
  options = options || {};
  const editorEl = document.getElementById(editorId);
  const textarea = document.getElementById(textareaId);
  if (!editorEl || !textarea || typeof Quill === 'undefined') return null;

  const quill = new Quill(editorEl, {
    theme: 'snow',
    placeholder: options.placeholder || 'Write the full news content here...',
    modules: {
      toolbar: options.toolbar || [
        [{ header: [2, 3, false] }],
        ['bold', 'italic', 'underline'],
        [{ list: 'ordered' }, { list: 'bullet' }],
        ['blockquote', 'link', 'image'],
        ['clean']
      ]
    }
  });

  // Facebook (and similar sites) render emoji as small <img> sprites whose
  // alt text IS the real Unicode emoji -- pasted as-is, Quill embeds a
  // broken/placeholder image instead of the emoji character, and because
  // each sprite sits inside Quill's block-level image embed rather than
  // flowing inline with the surrounding text, the paste also picks up
  // stray extra line breaks around every emoji. Swapping each sprite for
  // its plain-text alt (a short, space-free value is the signature of a
  // single emoji/emoji sequence, as opposed to a real content image, whose
  // alt is normally empty or a longer description) makes rich-text paste
  // match how the plain "Description" textarea already pastes Facebook
  // content correctly.
  const Delta = Quill.import('delta');

  quill.clipboard.addMatcher('IMG', function (node, delta) {
    const alt = (node.getAttribute('alt') || '').trim();

    if (alt && alt.length <= 8 && !/\s/.test(alt)) {
      return new Delta().insert(alt);
    }

    return delta;
  });

  function syncTextarea() {
    textarea.value = quill.getText().trim().length ? quill.root.innerHTML : '';
  }
  quill.on('text-change', syncTextarea);

  quill.setHtml = function (html) {
    quill.setContents([]);
    if (html) quill.clipboard.dangerouslyPasteHTML(html);
    syncTextarea();
  };

  return quill;
}

// Event descriptions use the same editor as news content, minus pictures
// (an event already has its own photo and PDF attachment).
const EVENT_DESCRIPTION_EDITOR = {
  placeholder: 'Describe the event. You can add links, bold text and lists.',
  toolbar: [
    [{ header: [2, 3, false] }],
    ['bold', 'italic', 'underline'],
    [{ list: 'ordered' }, { list: 'bullet' }],
    ['blockquote', 'link'],
    ['clean']
  ]
};

// Descriptions saved before the editor existed are plain text: turn their
// lines into paragraphs so they open in the editor as they looked.
function eventSummaryToEditorHtml(summary) {
  const text = String(summary || '');
  if (!text.trim()) return '';
  if (/<(p|br|ul|ol|li|a|strong|em|b|i|u|h[1-6]|blockquote)\b/i.test(text)) return text;
  const escape = function (value) {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };
  return text.split(/\r?\n/).map(function (line) {
    return '<p>' + (line.trim() ? escape(line) : '<br>') + '</p>';
  }).join('');
}

let eventEditSummaryQuill = null;

// News cover: a photo (compressed, up to 15MB) or a video (up to 100MB).
// Shows a preview in previewEl and returns the file to upload, or null
// (with an error in alertId) when it's too large.
async function prepareNewsCoverFile(file, alertId, previewEl) {
  const isVideo = file.type.startsWith('video/');
  const limit = isVideo ? 100 : 15;

  if (file.size > limit * 1024 * 1024) {
    showAlert(alertId, 'That ' + (isVideo ? 'video' : 'photo') + ' is ' + (file.size / (1024 * 1024)).toFixed(1) +
        'MB, which is over the ' + limit + 'MB limit. Please choose a smaller ' + (isVideo ? 'video' : 'photo') + '.', 'error');
    return null;
  }

  const prepared = isVideo ? file : await compressImageFile(file);

  if (previewEl) {
    const url = URL.createObjectURL(prepared);
    previewEl.innerHTML = isVideo
        ? '<video src="' + url + '" class="thumb-preview" muted controls preload="metadata" style="max-width:220px;"></video>'
        : '<img src="' + url + '" class="thumb-preview">';
  }

  return prepared;
}

// A stored cover URL ends in the uploaded file's extension.
function isVideoUrl(url) {
  return /\.(mp4|m4v|webm|mov|ogg|ogv|avi)$/i.test(String(url || ''));
}

// Gmail-style "pop out to a larger window" toggle for a rich-text editor shell.
function initRichTextExpandToggle(shellId, buttonId) {
  const shell = document.getElementById(shellId);
  const btn = document.getElementById(buttonId);
  if (!shell || !btn) return;

  function setExpanded(expanded) {
    shell.classList.toggle('is-fullscreen', expanded);
    document.body.classList.toggle('rte-fullscreen-active', expanded);
    btn.innerHTML = expanded ? '&#10529;' : '&#10530;';
    btn.title = expanded ? 'Collapse editor' : 'Expand editor';
    btn.setAttribute('aria-label', btn.title);
  }

  btn.addEventListener('click', function () {
    setExpanded(!shell.classList.contains('is-fullscreen'));
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && shell.classList.contains('is-fullscreen')) setExpanded(false);
  });
}

// Lets the logged-in staff user change their own password from the admin
// header (top bar, not tied to any content-management tab).
function initChangePassword() {
  const openBtn = document.getElementById('change-password-btn');
  const modal = document.getElementById('change-password-modal');
  const backdrop = document.getElementById('change-password-backdrop');
  const cancelBtn = document.getElementById('change-password-cancel');
  const form = document.getElementById('change-password-form');
  const alertBox = document.getElementById('change-password-alert');
  const currentInput = document.getElementById('change-password-current');
  const newInput = document.getElementById('change-password-new');
  const confirmInput = document.getElementById('change-password-confirm');
  const submitBtn = document.getElementById('change-password-submit');

  if (!openBtn || !modal) return;

  function openModal() {
    form.reset();
    alertBox.innerHTML = '';
    modal.hidden = false;
    currentInput.focus();
  }

  function closeModal() {
    modal.hidden = true;
  }

  openBtn.addEventListener('click', openModal);
  cancelBtn.addEventListener('click', closeModal);
  backdrop.addEventListener('click', closeModal);

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    alertBox.innerHTML = '';

    if (newInput.value !== confirmInput.value) {
      alertBox.innerHTML = '<div class="alert alert-error">New password and confirmation do not match.</div>';
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Updating...';

    try {
      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + getToken()
        },
        body: JSON.stringify({
          currentPassword: currentInput.value,
          newPassword: newInput.value
        })
      });

      const data = await res.json();

      if (!res.ok) {
        alertBox.innerHTML = '<div class="alert alert-error">' + (data.error || 'Could not update password.') + '</div>';
        return;
      }

      alertBox.innerHTML = '<div class="alert alert-success">Password updated.</div>';
      form.reset();
      setTimeout(closeModal, 1200);
    } catch (err) {
      console.error('Change password request failed:', err);
      alertBox.innerHTML = '<div class="alert alert-error">Could not reach the server. Please try again.</div>';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Update Password';
    }
  });
}

document.addEventListener('DOMContentLoaded', function () {
  const session = requireAuth();
  if (!session) return;
  document.getElementById('welcome-user').textContent = 'Signed in as ' + session.username;
  document.getElementById('logout-btn').addEventListener('click', logout);
  initChangePassword();

  let cpdEventAdminConfig = null;
  let otherEventAdminConfig = null;

  // Clears the "Add new item" forms for News, Gallery, CPD Events, and
  // Other Events whenever the admin switches main tabs, so half-entered
  // data from a previous visit doesn't linger (and accidentally get
  // submitted) when they come back to a tab later.
  function resetAddItemForms() {
    if (typeof resetTypeNewsForm === 'function') resetTypeNewsForm();
    if (typeof resetFileNewsForm === 'function') resetFileNewsForm();
    if (typeof resetAlbumForm === 'function') resetAlbumForm();
    if (cpdEventAdminConfig && typeof cpdEventAdminConfig.resetForm === 'function') cpdEventAdminConfig.resetForm();
    if (otherEventAdminConfig && typeof otherEventAdminConfig.resetForm === 'function') otherEventAdminConfig.resetForm();
  }

  // Clears every top-level status alert box (leftover "Confirmed." /
  // "Could not update..." messages) whenever the admin switches main tabs,
  // so a stale message from a previous visit doesn't linger when they come
  // back to a tab later. Scoped to div[tabindex="-1"] alert boxes only --
  // not the inline per-field <p> error messages, which share the same
  // aria-live="polite" attribute but shouldn't be swept here.
  function clearAllTabAlerts(scope) {
    (scope || document).querySelectorAll('div[aria-live="polite"][tabindex="-1"]').forEach(function (box) {
      // Two different alert patterns are in use across the admin panel:
      // some set box.className/textContent directly (e.g. the membership
      // applications alert), others inject an inner <div class="alert..">
      // via showAlert() and auto-clear it after 6s. Clearing both covers
      // either pattern regardless of which one owns a given box.
      clearTimeout(box._alertTimeout);
      box.className = '';
      box.innerHTML = '';
    });
  }

  // Phones and tablets: the section buttons are folded behind one toggle
  // showing the current section (CSS hides the toggle on wider screens).
  const sectionToggle = document.getElementById('admin-section-toggle');
  const sectionCurrent = document.getElementById('admin-section-current');
  const mainTabs = document.getElementById('admin-main-tabs');

  function setSectionMenuOpen(open) {
    if (!sectionToggle || !mainTabs) return;
    sectionToggle.setAttribute('aria-expanded', String(open));
    mainTabs.classList.toggle('is-open', open);
  }

  // The button's own text, without its count badge.
  function sectionLabel(btn) {
    return Array.from(btn.childNodes)
      .filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (sectionToggle) {
    sectionToggle.addEventListener('click', () => {
      setSectionMenuOpen(sectionToggle.getAttribute('aria-expanded') !== 'true');
    });
    const activeTab = document.querySelector('.main-tab-btn.active');
    if (activeTab && sectionCurrent) sectionCurrent.textContent = sectionLabel(activeTab);
  }

  document.querySelectorAll('.main-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.main-tab-btn').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      });
      document.querySelectorAll('.main-tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      document.getElementById(btn.dataset.maintab).classList.add('active');
      resetAddItemForms();
      clearAllTabAlerts();

      if (sectionToggle && sectionCurrent) {
        sectionCurrent.textContent = sectionLabel(btn);
        const wasOpen = sectionToggle.getAttribute('aria-expanded') === 'true';
        setSectionMenuOpen(false);
        // On phones the section starts below the menu; bring it into view.
        if (wasOpen && sectionToggle.offsetParent) {
          sectionToggle.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
      }
    });
  });
  // The .tab-btn/.tab-panel classes are reused by several unrelated button
  // groups (membership status filters, registration filters, query
  // filters) that don't use data-tab at all -- scope this to buttons that
  // actually declare data-tab, and to panels within the same admin-card,
  // so clicking one of those filters elsewhere doesn't strip "active" off
  // every .tab-panel in the document (which previously made the News
  // "Add Item" form disappear with no way to bring it back short of a
  // page refresh, since its own toggle buttons are hidden by design).
  document.querySelectorAll('.tab-btn[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const scope = btn.closest('.admin-card') || document;
      scope.querySelectorAll('.tab-btn[data-tab]').forEach(b => b.classList.remove('active'));
      scope.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(btn.dataset.tab).classList.add('active');
      // A status message (e.g. "Member deactivated.") belongs to the
      // sub-tab the admin just acted on -- clear it so it doesn't linger
      // when they switch to a different one (Member Directory's Newly
      // Accepted/Legacy Members/Deactivated Members/All Active Members).
      clearAllTabAlerts(scope);
    });
  });

  loadAdminNewsTable();
  loadAdminAlbumTable();
  initMembershipApplications();
  initContactQueries();
  initEditNewsForm();
  initAlbumTitleEditModal();
  initAlbumPhotosManager();
  initMembershipFees();
  initExecCommitteeAdmin();
  initSubCommitteesAdmin();
  initMemberDirectoryAdmin();

  function populateTimeSelectGroup(group) {
    if (!group) {
      return;
    }

    const hourSelect = document.getElementById(group.hour);
    const minuteSelect = document.getElementById(group.minute);
    const periodSelect = document.getElementById(group.period);

    if (!hourSelect || !minuteSelect || !periodSelect) {
      return;
    }

    for (let hour = 1; hour <= 12; hour++) {
      const value = String(hour);
      hourSelect.appendChild(new Option(value, value, hour === 12, hour === 12));
    }

    for (let minute = 0; minute < 60; minute++) {
      const value = String(minute).padStart(2, '0');
      minuteSelect.appendChild(new Option(value, value, minute === 0, minute === 0));
    }

    ['AM', 'PM'].forEach(function (period) {
      periodSelect.appendChild(
          new Option(period, period, period === 'AM', period === 'AM')
      );
    });
  }

  // 1-36 covers every realistic CPD programme length regardless of unit
  // (days, months, or years), defaulting to "1" -- the common one-day case.
  function populateDurationNumberSelect(selectId) {
    const select = document.getElementById(selectId);

    if (!select) {
      return;
    }

    for (let number = 1; number <= 36; number++) {
      const value = String(number);
      select.appendChild(new Option(value, value, number === 1, number === 1));
    }
  }

  function getTimeGroupValue(group) {
    if (!group) {
      return '';
    }

    const hourSelect = document.getElementById(group.hour);
    const minuteSelect = document.getElementById(group.minute);
    const periodSelect = document.getElementById(group.period);

    if (!hourSelect || !minuteSelect || !periodSelect) {
      return '';
    }

    return hourSelect.value + ':' + minuteSelect.value + ' ' + periodSelect.value;
  }

  function parseTimeToken(token) {
    const match = /^(\d{1,2}):?(\d{2})?\s*([AP]M)$/i.exec(String(token || '').trim());

    if (!match) {
      return null;
    }

    return {
      hour: String(parseInt(match[1], 10)),
      minute: (match[2] || '00').padStart(2, '0'),
      period: match[3].toUpperCase()
    };
  }

  function parseTimeRange(value) {
    if (!value) {
      return null;
    }

    const parts = String(value)
        .split(/[–—-]/)
        .map(function (part) { return part.trim(); })
        .filter(Boolean);

    if (parts.length < 2) {
      return null;
    }

    const start = parseTimeToken(parts[0]);
    const end = parseTimeToken(parts[parts.length - 1]);

    return start && end ? { start: start, end: end } : null;
  }

  function setTimeGroupValue(group, parsed) {
    if (!group || !parsed) {
      return;
    }

    const hourSelect = document.getElementById(group.hour);
    const minuteSelect = document.getElementById(group.minute);
    const periodSelect = document.getElementById(group.period);

    if (hourSelect) hourSelect.value = parsed.hour;
    if (minuteSelect) minuteSelect.value = parsed.minute;
    if (periodSelect) periodSelect.value = parsed.period;
  }

  // Shared by the "Add CPD Event" form and the "Update Event" modal: shows,
  // requires, and enables only the fee inputs that matter for the chosen
  // Fee Type and Audience, so the admin physically can't type into (or
  // leave a stray value in) a field that doesn't apply -- 'free' forces
  // both fees to 0, 'free_for_members' forces just the member fee to 0,
  // and a "Members Only" audience forces the non-member fee to 0 and
  // hides it regardless of fee type, since there's no such thing as a
  // non-member registering. Fields are hidden with an inline style (not
  // the `hidden` attribute) because `.fee-row`'s own `display:grid` rule
  // would otherwise win the cascade and leave a "hidden" field fully
  // visible and editable. clearOnSwitch blanks a field that just became
  // visible again (a fresh choice to make) -- used for the "Add" form,
  // but not the edit modal, where the field may already hold a real
  // saved value worth keeping as-is.
  function applyCpdFeeType(feeType, membersOnly, elements, clearOnSwitch) {
    const showMember = feeType === 'paid';
    const showNonMember = feeType !== 'free' && !membersOnly;

    [
      { field: elements.memberFeeField, input: elements.memberFeeInput, show: showMember },
      { field: elements.nonMemberFeeField, input: elements.nonMemberFeeInput, show: showNonMember }
    ].forEach(function (entry) {
      const wasHidden = entry.field.style.display === 'none';

      entry.field.style.display = entry.show ? '' : 'none';
      entry.input.required = entry.show;
      entry.input.disabled = !entry.show;

      if (!entry.show) {
        entry.input.value = '0.00';
      } else if (clearOnSwitch && wasHidden) {
        entry.input.value = '';
      }
    });
  }

  function initCpdFeeTypeSelector() {
    const select = document.getElementById('cpd-event-fee-type');
    const audienceSelect = document.getElementById('cpd-event-audience');
    const memberFeeField = document.getElementById('cpd-event-member-fee-field');
    const nonMemberFeeField = document.getElementById('cpd-event-non-member-fee-field');
    const memberFeeInput = document.getElementById('cpd-event-member-fee');
    const nonMemberFeeInput = document.getElementById('cpd-event-non-member-fee');
    const form = document.getElementById('cpd-event-form');

    if (!select || !audienceSelect || !memberFeeField || !nonMemberFeeField || !memberFeeInput || !nonMemberFeeInput) {
      return;
    }

    const elements = { memberFeeField, memberFeeInput, nonMemberFeeField, nonMemberFeeInput };

    function sync() {
      applyCpdFeeType(select.value, audienceSelect.value === 'Members Only', elements, true);
    }

    select.addEventListener('change', sync);
    audienceSelect.addEventListener('change', sync);

    if (form) {
      form.addEventListener('reset', function () {
        window.setTimeout(function () {
          select.value = 'paid';
          sync();
        }, 0);
      });
    }
  }

  function initCpdEventsAdmin() {
    cpdEventAdminConfig = {
      formId: 'cpd-event-form',
      alertId: 'cpd-event-alert',
      tableAlertId: 'cpd-events-table-alert',
      tableBodyId: 'cpd-events-table-body',
      photoInputId: 'cpd-event-photo-input',
      photoPreviewId: 'cpd-event-photo-preview',
      attachmentInputId: 'cpd-event-attachment-input',
      attachmentPreviewId: 'cpd-event-attachment-preview',
      endpoint: '/events/cpd',
      successMessage: 'CPD event published.',
      submitLabel: 'Publish CPD Event',
      typeOptions: ['Workshop', 'Training', 'Webinar', 'Seminar', 'Study Day', 'Conference', 'Educational Program', 'Certificate Program', 'Other'],
      statusOptions: ['Registration Open', 'Registration Opening Soon', 'Programme Announced Soon', 'Closed'],
      fields: {
        title: 'cpd-event-title',
        type: 'cpd-event-type',
        audience: 'cpd-event-audience',
        event_date: 'cpd-event-date',
        time: {
          start: {
            hour: 'cpd-event-start-hour',
            minute: 'cpd-event-start-minute',
            period: 'cpd-event-start-period'
          },
          end: {
            hour: 'cpd-event-end-hour',
            minute: 'cpd-event-end-minute',
            period: 'cpd-event-end-period'
          }
        },
        duration_number: 'cpd-event-duration-number',
        duration_unit: 'cpd-event-duration-unit',
        end_date: 'cpd-event-end-date',
        location: 'cpd-event-location',
        fee_type: 'cpd-event-fee-type',
        member_fee: 'cpd-event-member-fee',
        non_member_fee: 'cpd-event-non-member-fee',
        summary: 'cpd-event-summary',
        status: 'cpd-event-status'
      },
      optionalFields: ['end_date'],
      timePreviewId: 'cpd-event-time-preview'
    };

    populateDurationNumberSelect('cpd-event-duration-number');
    setupEventAdminForm(cpdEventAdminConfig);
  }

  function initOtherEventsAdmin() {
    otherEventAdminConfig = {
      formId: 'other-event-form',
      alertId: 'other-event-alert',
      tableAlertId: 'other-events-table-alert',
      tableBodyId: 'other-events-table-body',
      photoInputId: 'other-event-photo-input',
      photoPreviewId: 'other-event-photo-preview',
      endpoint: '/events/other',
      successMessage: 'Other event published.',
      submitLabel: 'Publish Other Event',
      typeOptions: ['Annual Conference', 'International Nurses Day', 'General Meeting', 'Annual General Meeting', 'Other Event'],
      statusOptions: ['Upcoming', 'Registration Open', 'Announcement Soon', 'Completed'],
      fields: {
        title: 'other-event-title',
        type: 'other-event-type',
        event_date: 'other-event-date',
        time: {
          start: {
            hour: 'other-event-start-hour',
            minute: 'other-event-start-minute',
            period: 'other-event-start-period'
          },
          end: {
            hour: 'other-event-end-hour',
            minute: 'other-event-end-minute',
            period: 'other-event-end-period'
          }
        },
        location: 'other-event-location',
        summary: 'other-event-summary',
        status: 'other-event-status'
      },
      timePreviewId: 'other-event-time-preview'
    };

    setupEventAdminForm(otherEventAdminConfig);
  }

  // ------------------------------------------------------------------
  // Shared "Update Event" modal (used by both CPD and Other events)
  // ------------------------------------------------------------------

  const EVENT_EDIT_TIME_FIELDS = {
    start: {
      hour: 'event-edit-start-hour',
      minute: 'event-edit-start-minute',
      period: 'event-edit-start-period'
    },
    end: {
      hour: 'event-edit-end-hour',
      minute: 'event-edit-end-minute',
      period: 'event-edit-end-period'
    }
  };

  let activeEditConfig = null;
  let activeEditItem = null;
  let editSelectedPhoto = null;
  let editSelectedAttachment = null;

  function escapeHtmlForModal(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
  }

  function getEventEditTimeValue() {
    const start = getTimeGroupValue(EVENT_EDIT_TIME_FIELDS.start);
    const end = getTimeGroupValue(EVENT_EDIT_TIME_FIELDS.end);

    return start && end ? start + '–' + end : '';
  }

  function updateEventEditTimePreview() {
    const previewEl = document.getElementById('event-edit-time-preview');

    if (!previewEl) {
      return;
    }

    const range = getEventEditTimeValue();

    previewEl.innerHTML = range
        ? 'Will be shown as: <strong>' + range + '</strong>'
        : '';
  }

  function openEventEditModal(config, item) {
    const modal = document.getElementById('event-edit-modal');

    if (!modal) {
      return;
    }

    activeEditConfig = config;
    activeEditItem = item;
    editSelectedPhoto = null;
    editSelectedAttachment = null;

    const isCpd = !!config.fields.audience;

    document.getElementById('event-edit-modal-title').textContent =
        isCpd ? 'Update CPD Event' : 'Update Other Event';

    document.getElementById('event-edit-alert').innerHTML = '';

    document.getElementById('event-edit-title').value = item.title || '';

    const typeSelect = document.getElementById('event-edit-type');
    const currentType = item.type || item.event_type || '';

    typeSelect.innerHTML = '';
    (config.typeOptions || []).forEach(function (type) {
      typeSelect.appendChild(new Option(type, type, false, currentType === type));
    });

    const audienceGroup = document.getElementById('event-edit-audience-group');

    if (isCpd) {
      audienceGroup.hidden = false;
      document.getElementById('event-edit-audience').value = item.audience || 'Open for Public';
    } else {
      audienceGroup.hidden = true;
    }

    document.getElementById('event-edit-date').value =
        String(item.event_date || item.eventDate || '').slice(0, 10);

    const defaultTime = { hour: '12', minute: '00', period: 'AM' };
    const parsedTime = parseTimeRange(item.time);

    setTimeGroupValue(EVENT_EDIT_TIME_FIELDS.start, parsedTime ? parsedTime.start : defaultTime);
    setTimeGroupValue(EVENT_EDIT_TIME_FIELDS.end, parsedTime ? parsedTime.end : defaultTime);
    updateEventEditTimePreview();

    const durationGroup = document.getElementById('event-edit-duration-group');

    if (isCpd) {
      durationGroup.hidden = false;

      const durationNumber = Number.isInteger(Number(item.duration_number)) && Number(item.duration_number) > 0
          ? String(Number(item.duration_number))
          : '1';
      const durationUnit = ['day', 'month', 'year'].includes(item.duration_unit)
          ? item.duration_unit
          : 'day';

      document.getElementById('event-edit-duration-number').value = durationNumber;
      document.getElementById('event-edit-duration-unit').value = durationUnit;
      document.getElementById('event-edit-end-date').value = String(item.end_date || '').slice(0, 10);
    } else {
      durationGroup.hidden = true;
    }

    document.getElementById('event-edit-location').value = item.location || '';

    const feesGroup = document.getElementById('event-edit-fees-group');

    if (isCpd) {
      feesGroup.hidden = false;

      const memberFee = item.member_fee !== undefined && item.member_fee !== null
          ? Number(item.member_fee)
          : 0;

      const nonMemberFee = item.non_member_fee !== undefined && item.non_member_fee !== null
          ? Number(item.non_member_fee)
          : 0;

      document.getElementById('event-edit-member-fee').value = memberFee.toFixed(2);
      document.getElementById('event-edit-non-member-fee').value = nonMemberFee.toFixed(2);

      const feeTypeSelect = document.getElementById('event-edit-fee-type');
      const feeType = ['paid', 'free', 'free_for_members'].includes(item.fee_type)
          ? item.fee_type
          : 'paid';

      if (feeTypeSelect) {
        feeTypeSelect.value = feeType;
        applyCpdFeeType(feeType, item.audience === 'Members Only', {
          memberFeeField: document.getElementById('event-edit-member-fee-field'),
          memberFeeInput: document.getElementById('event-edit-member-fee'),
          nonMemberFeeField: document.getElementById('event-edit-non-member-fee-field'),
          nonMemberFeeInput: document.getElementById('event-edit-non-member-fee')
        }, false);
      }
    } else {
      feesGroup.hidden = true;
    }

    if (eventEditSummaryQuill) {
      eventEditSummaryQuill.setHtml(eventSummaryToEditorHtml(item.summary));
    } else {
      document.getElementById('event-edit-summary').value = item.summary || '';
    }

    const statusSelect = document.getElementById('event-edit-status');

    statusSelect.innerHTML = '';
    (config.statusOptions || []).forEach(function (status) {
      statusSelect.appendChild(new Option(status, status, false, item.status === status));
    });

    const currentPhotoEl = document.getElementById('event-edit-current-photo');
    const photoUrl = item.photo_url || item.photoUrl;

    if (photoUrl) {
      const apiOrigin = SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');
      const imageUrl = /^https?:\/\//i.test(photoUrl) ? photoUrl : apiOrigin + photoUrl;

      currentPhotoEl.innerHTML =
          '<img src="' + imageUrl + '" alt="" onerror="this.style.display=\'none\';">' +
          '<span>Current photo &mdash; choose a new file below to replace it.</span>';
    } else {
      currentPhotoEl.innerHTML = '<span>No photo uploaded yet.</span>';
    }

    document.getElementById('event-edit-photo-input').value = '';
    document.getElementById('event-edit-photo-preview').innerHTML = '';

    const attachmentGroup = document.getElementById('event-edit-attachment-group');

    if (isCpd) {
      attachmentGroup.hidden = false;

      const currentAttachmentEl = document.getElementById('event-edit-current-attachment');
      const attachmentUrl = item.attachment_url;

      if (attachmentUrl) {
        const apiOrigin = SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');
        const fileUrl = /^https?:\/\//i.test(attachmentUrl) ? attachmentUrl : apiOrigin + attachmentUrl;

        currentAttachmentEl.innerHTML =
            '<a href="' + fileUrl + '" target="_blank" rel="noopener">' +
            escapeHtmlForModal(item.attachment_filename || 'Current attachment') +
            '</a><span> &mdash; choose a new file below to replace it.</span>';
      } else {
        currentAttachmentEl.innerHTML = '<span>No attachment uploaded yet.</span>';
      }

      document.getElementById('event-edit-attachment-input').value = '';
    } else {
      attachmentGroup.hidden = true;
    }

    modal.hidden = false;

    window.setTimeout(function () {
      document.getElementById('event-edit-title').focus();
    }, 0);
  }

  function closeEventEditModal() {
    const modal = document.getElementById('event-edit-modal');

    if (modal) {
      modal.hidden = true;
    }

    activeEditConfig = null;
    activeEditItem = null;
    editSelectedPhoto = null;
    editSelectedAttachment = null;
  }

  function initEventEditModal() {
    const modal = document.getElementById('event-edit-modal');

    if (!modal) {
      return;
    }

    populateTimeSelectGroup(EVENT_EDIT_TIME_FIELDS.start);
    populateTimeSelectGroup(EVENT_EDIT_TIME_FIELDS.end);
    populateDurationNumberSelect('event-edit-duration-number');

    eventEditSummaryQuill = createRichTextEditor(
        'event-edit-summary-editor',
        'event-edit-summary',
        EVENT_DESCRIPTION_EDITOR
    );
    initRichTextExpandToggle('event-edit-summary-shell', 'event-edit-summary-expand');

    [EVENT_EDIT_TIME_FIELDS.start, EVENT_EDIT_TIME_FIELDS.end].forEach(function (group) {
      [group.hour, group.minute, group.period].forEach(function (id) {
        const select = document.getElementById(id);

        if (select) {
          select.addEventListener('change', updateEventEditTimePreview);
        }
      });
    });

    const editFeeTypeSelect = document.getElementById('event-edit-fee-type');
    const editAudienceSelect = document.getElementById('event-edit-audience');

    if (editFeeTypeSelect && editAudienceSelect) {
      const syncEditFeeType = function () {
        applyCpdFeeType(editFeeTypeSelect.value, editAudienceSelect.value === 'Members Only', {
          memberFeeField: document.getElementById('event-edit-member-fee-field'),
          memberFeeInput: document.getElementById('event-edit-member-fee'),
          nonMemberFeeField: document.getElementById('event-edit-non-member-fee-field'),
          nonMemberFeeInput: document.getElementById('event-edit-non-member-fee')
        }, false);
      };

      editFeeTypeSelect.addEventListener('change', syncEditFeeType);
      editAudienceSelect.addEventListener('change', syncEditFeeType);
    }

    ['event-edit-member-fee', 'event-edit-non-member-fee'].forEach(function (id) {
      const input = document.getElementById(id);

      if (!input) {
        return;
      }

      input.addEventListener('blur', function () {
        if (input.value === '') {
          return;
        }

        const parsed = parseFloat(input.value);

        if (Number.isNaN(parsed)) {
          return;
        }

        input.value = parsed.toFixed(2);
      });
    });

    const photoInput = document.getElementById('event-edit-photo-input');
    const photoPreview = document.getElementById('event-edit-photo-preview');

    if (photoInput) {
      photoInput.addEventListener('change', function (event) {
        const file = event.target.files[0];

        if (!file) {
          editSelectedPhoto = null;

          if (photoPreview) {
            photoPreview.innerHTML = '';
          }

          return;
        }

        if (!file.type.startsWith('image/')) {
          showAlert('event-edit-alert', 'Please select an image file.', 'error');
          event.target.value = '';
          return;
        }

        if (file.size > 15 * 1024 * 1024) {
          showAlert('event-edit-alert', 'The photo must be smaller than 15 MB.', 'error');
          event.target.value = '';
          return;
        }

        editSelectedPhoto = file;

        const reader = new FileReader();

        reader.onload = function (readerEvent) {
          if (photoPreview) {
            photoPreview.innerHTML =
                '<img src="' + readerEvent.target.result + '" alt="Selected event photo preview" style="max-width:160px;max-height:100px;object-fit:cover;border-radius:6px;">';
          }
        };

        reader.readAsDataURL(file);
      });
    }

    const attachmentInput = document.getElementById('event-edit-attachment-input');

    if (attachmentInput) {
      attachmentInput.addEventListener('change', function (event) {
        const file = event.target.files[0];

        if (!file) {
          editSelectedAttachment = null;
          return;
        }

        if (file.type !== 'application/pdf') {
          showAlert('event-edit-alert', 'Please select a PDF file for the attachment.', 'error');
          event.target.value = '';
          return;
        }

        if (file.size > 15 * 1024 * 1024) {
          showAlert('event-edit-alert', 'The attachment must be smaller than 15 MB.', 'error');
          event.target.value = '';
          return;
        }

        editSelectedAttachment = file;
      });
    }

    const closeButton = document.getElementById('event-edit-close');
    const cancelButton = document.getElementById('event-edit-cancel');
    const backdrop = modal.querySelector('.admin-confirm-backdrop');

    if (closeButton) closeButton.addEventListener('click', closeEventEditModal);
    if (cancelButton) cancelButton.addEventListener('click', closeEventEditModal);
    if (backdrop) backdrop.addEventListener('click', closeEventEditModal);

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !modal.hidden) {
        closeEventEditModal();
      }
    });

    const form = document.getElementById('event-edit-form');

    if (!form) {
      return;
    }

    form.addEventListener('submit', async function (event) {
      event.preventDefault();

      if (!activeEditConfig || !activeEditItem) {
        return;
      }

      const config = activeEditConfig;
      const isCpd = !!config.fields.audience;

      const editFields = {
        title: 'event-edit-title',
        type: 'event-edit-type',
        event_date: 'event-edit-date',
        time: EVENT_EDIT_TIME_FIELDS,
        location: 'event-edit-location',
        summary: 'event-edit-summary',
        status: 'event-edit-status'
      };

      if (isCpd) {
        editFields.audience = 'event-edit-audience';
        editFields.fee_type = 'event-edit-fee-type';
        editFields.member_fee = 'event-edit-member-fee';
        editFields.non_member_fee = 'event-edit-non-member-fee';
        editFields.duration_number = 'event-edit-duration-number';
        editFields.duration_unit = 'event-edit-duration-unit';
        editFields.end_date = 'event-edit-end-date';
      }

      const optionalEditFields = ['end_date'];
      const formData = new FormData();
      let hasMissingField = false;

      Object.keys(editFields).forEach(function (fieldName) {
        let value;

        if (fieldName === 'time') {
          value = getEventEditTimeValue();
        } else {
          const input = document.getElementById(editFields[fieldName]);
          value = input ? input.value.trim() : '';
        }

        if (!value && optionalEditFields.indexOf(fieldName) === -1) {
          hasMissingField = true;
        }

        formData.append(fieldName, value);
      });

      if (hasMissingField) {
        showAlert('event-edit-alert', 'Please complete all required fields.', 'error');
        return;
      }

      if (editSelectedPhoto) {
        formData.append('photo', editSelectedPhoto);
      }

      if (isCpd && editSelectedAttachment) {
        formData.append('attachment', editSelectedAttachment);
      }

      const submitButton = form.querySelector('button[type="submit"]');

      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Saving...';
      }

      try {
        const response = await fetch(
            SLNA_CONFIG.API_BASE_URL + config.endpoint + '/' + encodeURIComponent(activeEditItem.id),
            {
              method: 'PUT',
              headers: {
                Authorization: 'Bearer ' + getToken()
              },
              body: formData
            }
        );

        if (!response.ok) {
          throw new Error(await parseApiError(response));
        }

        closeEventEditModal();
        showAlert(config.tableAlertId || config.alertId, 'Event updated.', 'success');

        if (typeof config.reload === 'function') {
          await config.reload();
        }
      } catch (error) {
        const message = error instanceof TypeError
            ? networkErrorMessage(error)
            : (error.message || 'Could not update this event.');

        showAlert('event-edit-alert', message, 'error');
      } finally {
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = 'Save Changes';
        }
      }
    });
  }

  initCpdEventsAdmin();
  initCpdFeeTypeSelector();
  initOtherEventsAdmin();
  initEventEditModal();

  // ------------------------------------------------------------------
  // Event Registrations admin: list CPD events, view/confirm/reject
  // registrations (and their bank receipts) submitted for each one.
  // ------------------------------------------------------------------

  let registrationEventsById = {};
  let registrationsByEventId = {};
  let registrationCountsByEventId = {};
  let activeRegistrationEventId = null;
  let registrationStatusFilter = 'All';
  let registrationSearchTerm = '';

  function formatRegistrationFee(value) {
    const parsed = Number(value);

    return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00';
  }

  function formatRegistrationDate(value) {
    if (!value) {
      return '—';
    }

    const date = new Date(String(value).slice(0, 10) + 'T00:00:00');

    if (Number.isNaN(date.getTime())) {
      return escapeHtmlForModal(value);
    }

    return date.toLocaleDateString('en-GB');
  }

  function registrationStatusClass(status) {
    const value = String(status || '').toLowerCase();

    if (value === 'confirmed') return 'status-confirmed';
    if (value === 'rejected') return 'status-rejected';

    return 'status-pending';
  }

  // Receipts live in the private R2 bucket now, so they're no longer a
  // plain URL -- open a blank tab immediately (so the popup isn't blocked),
  // then fill it in with an authenticated fetch, mirroring how protected
  // membership documents are opened.
  async function openRegistrationReceipt(registrationId) {
    let previewWindow = window.open('', '_blank');

    if (!previewWindow) {
      showAlert(
          'registration-review-alert',
          'The receipt could not be opened because the browser blocked the new tab. Please allow pop-ups for this site and try again.',
          'error'
      );
      return;
    }

    previewWindow.document.write(
        '<!DOCTYPE html>' +
        '<html>' +
        '<head><title>Loading receipt...</title></head>' +
        '<body style="font-family:Arial,sans-serif;padding:24px;">' +
        '<p>Loading receipt...</p>' +
        '</body>' +
        '</html>'
    );

    try {
      const response = await fetch(
          SLNA_CONFIG.API_BASE_URL + '/event-registrations/' + encodeURIComponent(registrationId) + '/receipt',
          { headers: { Authorization: 'Bearer ' + getToken() } }
      );

      if (!response.ok) {
        throw new Error(await parseApiError(response));
      }

      const receiptBlob = await response.blob();
      const receiptUrl = URL.createObjectURL(receiptBlob);

      previewWindow.location.replace(receiptUrl);

      window.setTimeout(function () {
        URL.revokeObjectURL(receiptUrl);
      }, 60000);
    } catch (error) {
      if (previewWindow && !previewWindow.closed) {
        previewWindow.close();
      }

      showAlert(
          'registration-review-alert',
          error.message || 'Could not open the receipt.',
          'error'
      );
    }
  }

  function renderRegistrationEventsTable() {
    const tbody = document.getElementById('event-registrations-events-body');

    if (!tbody) {
      return;
    }

    const events = Object.values(registrationEventsById);

    if (!events.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="empty-table-state">
            No CPD events published yet.
          </td>
        </tr>
      `;
      return;
    }

    events.sort(function (a, b) {
      return new Date(b.event_date) - new Date(a.event_date);
    });

    tbody.innerHTML = events.map(function (event) {
      const count = registrationCountsByEventId[event.id] || 0;

      return `
        <tr>
          <td>${escapeHtmlForModal(event.title)}</td>
          <td>${formatRegistrationDate(event.event_date)}</td>
          <td>${escapeHtmlForModal(event.status)}</td>
          <td>Member: ${formatRegistrationFee(event.member_fee)}<br>Non-Member: ${formatRegistrationFee(event.non_member_fee)}</td>
          <td>${count}</td>
          <td>
            <button
                    type="button"
                    class="btn btn-outline btn-sm"
                    data-registration-event-id="${event.id}"
            >
              View Registrations
            </button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderRegistrationReviewBody() {
    const tbody = document.getElementById('registration-review-body');

    if (!tbody) {
      return;
    }

    const all = registrationsByEventId[activeRegistrationEventId] || [];

    const searchTerm = registrationSearchTerm.trim().toLowerCase();

    let registrations = all.filter(function (registration) {
      const status = registration.status || 'Pending';

      if (registrationStatusFilter !== 'All' && status !== registrationStatusFilter) {
        return false;
      }

      if (!searchTerm) {
        return true;
      }

      const haystack = [
        registration.nic,
        registration.email,
        registration.full_name,
        registration.membership_number
      ].join(' ').toLowerCase();

      return haystack.indexOf(searchTerm) !== -1;
    });

    registrations = registrations.slice().sort(function (a, b) {
      const aPending = (a.status || 'Pending') === 'Pending' ? 0 : 1;
      const bPending = (b.status || 'Pending') === 'Pending' ? 0 : 1;

      return aPending - bPending;
    });

    if (!registrations.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" class="empty-table-state">
            ${all.length
              ? 'No registrations match this filter or search.'
              : 'No registrations submitted for this event yet.'}
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = registrations.map(function (registration) {
      const status = registration.status || 'Pending';
      const isNonMember = registration.registrant_type === 'Non-Member';

      return `
        <tr class="${isNonMember ? 'registration-row-non-member' : ''}">
          <td>${escapeHtmlForModal(registration.full_name)}</td>
          <td>
            ${escapeHtmlForModal(registration.nic)}
            ${registration.email
              ? '<br><span class="admin-muted">' + escapeHtmlForModal(registration.email) + '</span>'
              : ''}
          </td>
          <td>${escapeHtmlForModal(registration.registrant_type)}</td>
          <td>${escapeHtmlForModal(registration.membership_number || '—')}</td>
          <td>${formatRegistrationFee(registration.paid_amount)}</td>
          <td>${escapeHtmlForModal(registration.pay_by)}</td>
          <td>
            ${registration.receipt_url
              ? `<button type="button" class="btn btn-outline btn-sm" data-view-receipt data-registration-id="${registration.id}">View Receipt</button>`
              : '—'}
          </td>
          <td>
            <span class="registration-status-badge ${registrationStatusClass(status)}">
              ${escapeHtmlForModal(status)}
            </span>
            ${status === 'Rejected' && registration.rejection_reason
              ? `<p class="registration-rejection-reason">${escapeHtmlForModal(registration.rejection_reason)}</p>`
              : ''}
          </td>
          <td>
            <div class="row-actions">
              ${status === 'Rejected'
                ? `
                  <button
                          type="button"
                          class="btn btn-outline btn-sm"
                          data-registration-action="Confirmed"
                          data-registration-id="${registration.id}"
                  >
                    Confirm Back
                  </button>
                `
                : `
                  <button
                          type="button"
                          class="btn btn-outline btn-sm"
                          data-registration-action="Confirmed"
                          data-registration-id="${registration.id}"
                          ${status === 'Confirmed' ? 'disabled' : ''}
                  >
                    Confirm
                  </button>
                  <button
                          type="button"
                          class="btn btn-outline btn-sm"
                          data-registration-action="Rejected"
                          data-registration-id="${registration.id}"
                  >
                    Reject
                  </button>
                `}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  // Fetches just this one event's registrations on demand (scoped with
  // ?event_id=), rather than relying on the bulk fetch that used to pull
  // every CPD event's registrations together -- see loadEventRegistrationsAdmin.
  async function loadRegistrationsForEvent(eventId) {
    try {
      const response = await fetch(
          SLNA_CONFIG.API_BASE_URL + '/event-registrations?category=cpd&event_id=' + encodeURIComponent(eventId),
          { headers: { Authorization: 'Bearer ' + getToken() } }
      );

      if (!response.ok) {
        throw new Error(await parseApiError(response));
      }

      registrationsByEventId[eventId] = await response.json();
    } catch (error) {
      registrationsByEventId[eventId] = registrationsByEventId[eventId] || [];

      const message = error instanceof TypeError
          ? networkErrorMessage(error)
          : (error.message || 'Could not load registrations for this event.');

      showAlert('registration-review-alert', message, 'error');
    }
  }

  async function openRegistrationReviewModal(eventId) {
    const modal = document.getElementById('registration-review-modal');
    const event = registrationEventsById[eventId];

    if (!modal || !event) {
      return;
    }

    activeRegistrationEventId = eventId;
    registrationStatusFilter = 'All';
    registrationSearchTerm = '';

    document.getElementById('registration-review-modal-title').textContent =
        'Registrations — ' + event.title;

    document.getElementById('registration-review-alert').innerHTML = '';

    document.getElementById('registration-review-fees').textContent =
        'Event Fee — Member: LKR ' + formatRegistrationFee(event.member_fee) +
        '  |  Non-Member: LKR ' + formatRegistrationFee(event.non_member_fee);

    const searchInput = document.getElementById('registration-review-search');

    if (searchInput) {
      searchInput.value = '';
    }

    document.querySelectorAll('[data-registration-filter]').forEach(function (button) {
      button.classList.toggle('active', button.getAttribute('data-registration-filter') === 'All');
    });

    modal.hidden = false;

    const reviewBody = document.getElementById('registration-review-body');

    if (reviewBody) {
      reviewBody.innerHTML = `
        <tr>
          <td colspan="9" class="empty-table-state">Loading registrations…</td>
        </tr>
      `;
    }

    await loadRegistrationsForEvent(eventId);

    // The admin may have closed the modal (or opened a different event)
    // while the fetch was in flight -- don't clobber whatever's showing now.
    if (activeRegistrationEventId !== eventId) {
      return;
    }

    renderRegistrationReviewBody();
  }

  async function refreshActiveRegistrations() {
    if (activeRegistrationEventId === null) {
      return;
    }

    const reviewBody = document.getElementById('registration-review-body');

    if (reviewBody) {
      reviewBody.innerHTML = `
        <tr>
          <td colspan="9" class="empty-table-state">Loading registrations…</td>
        </tr>
      `;
    }

    await loadRegistrationsForEvent(activeRegistrationEventId);

    if (activeRegistrationEventId === null) {
      return;
    }

    renderRegistrationReviewBody();
  }

  function closeRegistrationReviewModal() {
    const modal = document.getElementById('registration-review-modal');

    if (modal) {
      modal.hidden = true;
    }

    activeRegistrationEventId = null;
  }

  async function downloadRegistrationExport(format) {
    if (!activeRegistrationEventId) {
      return;
    }

    const url = SLNA_CONFIG.API_BASE_URL + '/event-registrations/export/' + format +
        '?category=cpd&event_id=' + encodeURIComponent(activeRegistrationEventId) +
        '&status=' + encodeURIComponent(registrationStatusFilter);

    try {
      const response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + getToken() }
      });

      if (!response.ok) {
        throw new Error(await parseApiError(response));
      }

      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);

      const disposition = response.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : ('registrations.' + (format === 'excel' ? 'xlsx' : 'pdf'));

      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();

      window.setTimeout(function () {
        URL.revokeObjectURL(blobUrl);
      }, 60000);
    } catch (error) {
      const message = error instanceof TypeError
          ? networkErrorMessage(error)
          : (error.message || 'Could not generate the export.');

      showAlert('registration-review-alert', message, 'error');
    }
  }

  // Loads the CPD events list plus a lightweight per-event registration
  // *count* -- not the registrations themselves. Individual registrations
  // are fetched on demand, per event, only when the admin opens that
  // event's "View Registrations" modal (see loadRegistrationsForEvent).
  // This keeps the summary table's network/DOM cost tied to the number of
  // events rather than the number of registrations across all of them.
  async function loadEventRegistrationsAdmin() {
    try {
      const [eventsResponse, countsResponse] = await Promise.all([
        fetch(SLNA_CONFIG.API_BASE_URL + '/events/cpd', {
          headers: { Authorization: 'Bearer ' + getToken() }
        }),
        fetch(SLNA_CONFIG.API_BASE_URL + '/event-registrations/counts?category=cpd', {
          headers: { Authorization: 'Bearer ' + getToken() }
        })
      ]);

      if (!eventsResponse.ok || !countsResponse.ok) {
        throw new Error('Could not load events or registration counts.');
      }

      const events = await eventsResponse.json();
      const counts = await countsResponse.json();

      registrationEventsById = {};
      events.forEach(function (event) {
        registrationEventsById[event.id] = event;
      });

      registrationCountsByEventId = {};
      counts.forEach(function (row) {
        registrationCountsByEventId[row.event_id] = row.count;
      });

      renderRegistrationEventsTable();
    } catch (error) {
      const tbody = document.getElementById('event-registrations-events-body');

      if (tbody) {
        tbody.innerHTML = `
          <tr>
            <td colspan="6" class="empty-table-state">
              Could not load CPD events or registration counts.
            </td>
          </tr>
        `;
      }

      console.error(error);
    }
  }

  function initEventRegistrationsAdmin() {
    const panel = document.getElementById('maintab-event-registrations');

    if (!panel) {
      return;
    }

    const eventsBody = document.getElementById('event-registrations-events-body');

    if (eventsBody) {
      eventsBody.addEventListener('click', function (event) {
        const viewButton = event.target.closest('[data-registration-event-id]');

        if (!viewButton) {
          return;
        }

        openRegistrationReviewModal(Number(viewButton.getAttribute('data-registration-event-id')));
      });
    }

    const modal = document.getElementById('registration-review-modal');
    const closeButton = document.getElementById('registration-review-close');
    const backdrop = modal ? modal.querySelector('.admin-confirm-backdrop') : null;
    const reviewBody = document.getElementById('registration-review-body');

    if (closeButton) closeButton.addEventListener('click', closeRegistrationReviewModal);
    if (backdrop) backdrop.addEventListener('click', closeRegistrationReviewModal);

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && modal && !modal.hidden) {
        closeRegistrationReviewModal();
      }
    });

    if (reviewBody) {
      reviewBody.addEventListener('click', async function (event) {
        const receiptButton = event.target.closest('[data-view-receipt]');

        if (receiptButton) {
          openRegistrationReceipt(receiptButton.getAttribute('data-registration-id'));
          return;
        }

        const actionButton = event.target.closest('[data-registration-action]');

        if (!actionButton) {
          return;
        }

        const status = actionButton.getAttribute('data-registration-action');
        const registrationId = actionButton.getAttribute('data-registration-id');

        let rejectionReason = null;

        if (status === 'Confirmed') {
          const confirmed = await showSimpleConfirm({
            title: 'Confirm Registration',
            message: 'Are you sure you want to confirm this registration? The registrant will be notified by email.',
            confirmText: 'Confirm',
            danger: false
          });

          if (!confirmed) {
            return;
          }
        } else if (status === 'Rejected') {
          rejectionReason = await showEventRegistrationRejectPrompt();

          if (!rejectionReason) {
            return;
          }
        }

        try {
          const body = { status: status };

          if (status === 'Rejected') {
            body.rejectionReason = rejectionReason;
          }

          const response = await fetch(
              SLNA_CONFIG.API_BASE_URL + '/event-registrations/' + encodeURIComponent(registrationId) + '/status',
              {
                method: 'PATCH',
                headers: {
                  Authorization: 'Bearer ' + getToken(),
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify(body)
              }
          );

          if (!response.ok) {
            throw new Error(await parseApiError(response));
          }

          const data = await response.json();
          const updated = data.registration;

          const list = registrationsByEventId[activeRegistrationEventId] || [];
          const index = list.findIndex(function (item) { return item.id === updated.id; });

          if (index !== -1) {
            list[index] = updated;
          }

          renderRegistrationReviewBody();

          showAlert(
              'registration-review-alert',
              'Registration marked as ' + status + '.',
              'success'
          );
        } catch (error) {
          const message = error instanceof TypeError
              ? networkErrorMessage(error)
              : (error.message || 'Could not update the registration.');

          showAlert('registration-review-alert', message, 'error');
        }
      });
    }

    document.querySelectorAll('[data-registration-filter]').forEach(function (button) {
      button.addEventListener('click', function () {
        registrationStatusFilter = button.getAttribute('data-registration-filter');

        document.querySelectorAll('[data-registration-filter]').forEach(function (other) {
          other.classList.toggle('active', other === button);
        });

        renderRegistrationReviewBody();
      });
    });

    const searchInput = document.getElementById('registration-review-search');

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        registrationSearchTerm = searchInput.value;
        renderRegistrationReviewBody();
      });
    }

    const exportPdfButton = document.getElementById('registration-export-pdf');
    const exportExcelButton = document.getElementById('registration-export-excel');

    if (exportPdfButton) {
      exportPdfButton.addEventListener('click', function () {
        downloadRegistrationExport('pdf');
      });
    }

    if (exportExcelButton) {
      exportExcelButton.addEventListener('click', function () {
        downloadRegistrationExport('excel');
      });
    }

    const refreshEventsButton = document.getElementById('refresh-event-registrations-events');

    if (refreshEventsButton) {
      refreshEventsButton.addEventListener('click', function () {
        loadEventRegistrationsAdmin();
      });
    }

    const refreshRegistrationsButton = document.getElementById('registration-review-refresh');

    if (refreshRegistrationsButton) {
      refreshRegistrationsButton.addEventListener('click', function () {
        refreshActiveRegistrations();
      });
    }

    loadEventRegistrationsAdmin();
  }

  initEventRegistrationsAdmin();

  function getRegistrationCount(item) {
    const raw = item.registrationCount !== undefined ? item.registrationCount : item.registration_count;
    const parsed = Number(raw);

    return Number.isFinite(parsed) ? parsed : 0;
  }

  // ------------------------------------------------------------------
  // Shared "Delete Event" confirmation modal (used by both CPD and Other
  // events -- wired once here, since the modal is a single shared DOM
  // element, rather than once per setupEventAdminForm() call).
  // ------------------------------------------------------------------
  const eventDeleteModal = document.getElementById('event-delete-confirm-modal');
  const eventDeleteModalName = document.getElementById('event-delete-confirm-name');
  const eventDeleteModalMessage = document.getElementById('event-delete-confirm-message');
  const eventDeleteModalWarning = document.getElementById('event-delete-confirm-warning');
  const cancelEventDeleteButton = document.getElementById('cancel-event-delete-confirmation');
  const confirmEventDeleteButton = document.getElementById('confirm-event-delete-modal');

  let pendingEventDelete = null;

  function closeEventDeleteConfirmModal() {
    if (!eventDeleteModal) {
      return;
    }

    eventDeleteModal.hidden = true;
    pendingEventDelete = null;
  }

  function openEventDeleteConfirmModal(config, item, eventId) {
    if (!eventDeleteModal) {
      return;
    }

    const registrationCount = getRegistrationCount(item);

    pendingEventDelete = { config, eventId };

    eventDeleteModalName.textContent = item.title || ('Event #' + eventId);

    if (registrationCount > 0) {
      eventDeleteModalMessage.innerHTML =
          '<strong>This event has ' + registrationCount + ' registration' + (registrationCount === 1 ? '' : 's') + '.</strong>';

      eventDeleteModalWarning.innerHTML =
          '<strong>Deleting this event will also permanently delete ' +
          (registrationCount === 1 ? 'that registration record' : 'all ' + registrationCount + ' registration records') +
          '. This action cannot be undone.</strong>';

      eventDeleteModalWarning.hidden = false;
    } else {
      eventDeleteModalMessage.textContent = 'Are you sure you want to delete this event? This action cannot be undone.';
      eventDeleteModalWarning.hidden = true;
      eventDeleteModalWarning.textContent = '';
    }

    eventDeleteModal.hidden = false;
    confirmEventDeleteButton.focus();
  }

  async function submitEventDeleteConfirmation() {
    if (!pendingEventDelete) {
      closeEventDeleteConfirmModal();
      return;
    }

    const { config, eventId } = pendingEventDelete;
    const tableAlertId = config.tableAlertId || config.alertId;

    confirmEventDeleteButton.disabled = true;
    confirmEventDeleteButton.textContent = 'Deleting...';

    try {
      const response = await fetch(
          SLNA_CONFIG.API_BASE_URL + config.endpoint + '/' + encodeURIComponent(eventId),
          {
            method: 'DELETE',
            headers: { Authorization: 'Bearer ' + getToken() }
          }
      );

      if (!response.ok) {
        throw new Error(await parseApiError(response));
      }

      closeEventDeleteConfirmModal();
      showAlert(tableAlertId, 'Event deleted.', 'success');

      if (typeof config.reload === 'function') {
        await config.reload();
      }
    } catch (error) {
      const message = error instanceof TypeError
          ? networkErrorMessage(error)
          : (error.message || 'Could not delete this event.');

      closeEventDeleteConfirmModal();
      showAlert(tableAlertId, message, 'error');
    } finally {
      confirmEventDeleteButton.disabled = false;
      confirmEventDeleteButton.textContent = 'Delete Event';
    }
  }

  if (cancelEventDeleteButton) {
    cancelEventDeleteButton.addEventListener('click', closeEventDeleteConfirmModal);
  }

  if (confirmEventDeleteButton) {
    confirmEventDeleteButton.addEventListener('click', submitEventDeleteConfirmation);
  }

  if (eventDeleteModal) {
    const eventDeleteBackdrop = eventDeleteModal.querySelector('.admin-confirm-backdrop');

    if (eventDeleteBackdrop) {
      eventDeleteBackdrop.addEventListener('click', closeEventDeleteConfirmModal);
    }
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && eventDeleteModal && !eventDeleteModal.hidden) {
      closeEventDeleteConfirmModal();
    }
  });

  function setupEventAdminForm(config) {
    const form = document.getElementById(config.formId);

    if (!form) {
      return;
    }

    const tableBody = document.getElementById(config.tableBodyId);
    const photoInput = document.getElementById(config.photoInputId);
    const photoPreview = document.getElementById(config.photoPreviewId);
    const attachmentInput = config.attachmentInputId
        ? document.getElementById(config.attachmentInputId)
        : null;
    const attachmentPreview = config.attachmentPreviewId
        ? document.getElementById(config.attachmentPreviewId)
        : null;

    let selectedPhoto = null;
    let selectedAttachment = null;
    let currentItems = [];

    const summaryQuill = createRichTextEditor(
        config.fields.summary + '-editor',
        config.fields.summary,
        EVENT_DESCRIPTION_EDITOR
    );
    initRichTextExpandToggle(config.fields.summary + '-shell', config.fields.summary + '-expand');

    if (config.fields.time && typeof config.fields.time === 'object') {
      populateTimeSelectGroup(config.fields.time.start);
      populateTimeSelectGroup(config.fields.time.end);
    }

    function getValue(fieldName) {
      const fieldRef = config.fields[fieldName];

      if (fieldName === 'time' && fieldRef && typeof fieldRef === 'object') {
        const start = getTimeGroupValue(fieldRef.start);
        const end = getTimeGroupValue(fieldRef.end);

        return start && end ? start + '–' + end : '';
      }

      const input = document.getElementById(fieldRef);

      return input ? input.value.trim() : '';
    }

    function updateTimePreview() {
      if (!config.timePreviewId) {
        return;
      }

      const previewEl = document.getElementById(config.timePreviewId);

      if (!previewEl) {
        return;
      }

      const range = getValue('time');

      previewEl.innerHTML = range
          ? 'Will be shown as: <strong>' + escapeHtml(range) + '</strong>'
          : '';
    }

    if (config.timePreviewId && config.fields.time && typeof config.fields.time === 'object') {
      [config.fields.time.start, config.fields.time.end].forEach(function (group) {
        if (!group) {
          return;
        }

        [group.hour, group.minute, group.period].forEach(function (id) {
          const select = document.getElementById(id);

          if (select) {
            select.addEventListener('change', updateTimePreview);
          }
        });
      });

      updateTimePreview();
    }

    [config.fields.member_fee, config.fields.non_member_fee].forEach(function (id) {
      if (!id) {
        return;
      }

      const input = document.getElementById(id);

      if (!input) {
        return;
      }

      input.addEventListener('blur', function () {
        if (input.value === '') {
          return;
        }

        const parsed = parseFloat(input.value);

        if (Number.isNaN(parsed)) {
          return;
        }

        input.value = parsed.toFixed(2);
      });
    });

    function escapeHtml(value) {
      return String(value || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#039;');
    }

    function formatDate(value) {
      if (!value) {
        return '—';
      }

      const date = new Date(value + 'T00:00:00');

      if (Number.isNaN(date.getTime())) {
        return escapeHtml(value);
      }

      return date.toLocaleDateString('en-GB');
    }

    function getItemValue(item, camelCase, snakeCase) {
      return item[camelCase] || item[snakeCase] || '';
    }

    function renderPhoto(item) {
      const storedPhotoUrl =
          item.photo_url ||
          item.photoUrl ||
          item.image_url ||
          item.imageUrl ||
          '';

      if (!storedPhotoUrl) {
        return '—';
      }

      const apiOrigin = SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');

      const imageUrl = /^https?:\/\//i.test(storedPhotoUrl)
          ? storedPhotoUrl
          : apiOrigin + storedPhotoUrl;

      return `
    <img
            src="${escapeHtml(imageUrl)}"
            class="thumb-preview"
            alt=""
            style="width:60px;height:45px;object-fit:cover;border-radius:4px;"
            onerror="this.style.display='none';"
    >
  `;
    }

    const hasAudienceFeeColumns = !!config.fields.audience;
    const columnCount = hasAudienceFeeColumns ? 8 : 6;

    function formatFee(value) {
      const parsed = Number(value);

      return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00';
    }

    function renderRow(item) {
      const title = getItemValue(item, 'title', 'title');
      const type = getItemValue(item, 'type', 'event_type');
      const date = getItemValue(item, 'eventDate', 'event_date');
      const location = getItemValue(item, 'location', 'location');
      const status = getItemValue(item, 'status', 'status');
      const audience = getItemValue(item, 'audience', 'audience');
      const memberFee = getItemValue(item, 'memberFee', 'member_fee');
      const nonMemberFee = getItemValue(item, 'nonMemberFee', 'non_member_fee');
      const registrationCount = getRegistrationCount(item);
      const id = item.id;

      return `
      <tr>
        <td>${renderPhoto(item)}</td>
        <td>${escapeHtml(title)}</td>
        <td>${escapeHtml(type)}</td>
        <td>${formatDate(date)}<br><span class="admin-muted">${escapeHtml(location)}</span></td>
        ${
        hasAudienceFeeColumns
            ? `<td>${escapeHtml(audience)}</td>
               <td>Member: ${formatFee(memberFee)}<br>Non-Member: ${formatFee(nonMemberFee)}</td>`
            : ''
      }
        <td>${escapeHtml(status)}${
          hasAudienceFeeColumns
              ? `<br><span style="font-size:12px;color:var(--muted);">${registrationCount} registration${registrationCount === 1 ? '' : 's'}</span>`
              : ''
      }</td>
        <td>
          ${
          id
              ? `<div class="row-actions">
                   <button
                           type="button"
                           class="btn btn-outline btn-sm"
                           data-event-edit-id="${escapeHtml(id)}"
                   >
                         Update
                   </button>
                   ${
                  hasAudienceFeeColumns && status === 'Registration Open'
                      ? `<button
                               type="button"
                               class="btn btn-outline btn-sm"
                               data-event-close-registration-id="${escapeHtml(id)}"
                         >
                               Close Registration
                         </button>`
                      : ''
              }
                   <button
                           type="button"
                           class="btn btn-outline btn-sm"
                           data-event-delete-id="${escapeHtml(id)}"
                   >
                         Delete
                   </button>
                 </div>`
              : '—'
      }
        </td>
      </tr>
    `;
    }

    async function loadItems() {
      if (!tableBody) {
        return;
      }

      try {
        const response = await fetch(
            SLNA_CONFIG.API_BASE_URL + config.endpoint,
            {
              headers: {
                Authorization: 'Bearer ' + getToken()
              }
            }
        );

        if (!response.ok) {
          throw new Error('Could not load events.');
        }

        const data = await response.json();
        const items = Array.isArray(data)
            ? data
            : data.items || data.events || [];

        currentItems = items;

        if (!items.length) {
          tableBody.innerHTML = `
          <tr>
            <td colspan="${columnCount}" class="empty-table-state">
              No events published yet.
            </td>
          </tr>
        `;

          return;
        }

        tableBody.innerHTML = items.map(renderRow).join('');
      } catch (error) {
        console.error(error);

        tableBody.innerHTML = `
        <tr>
          <td colspan="${columnCount}" class="empty-table-state">
            Could not load events. The backend endpoint may not be available yet.
          </td>
        </tr>
      `;
      }
    }

    config.reload = loadItems;

    config.resetForm = function () {
      form.reset();
      if (summaryQuill) summaryQuill.setHtml('');
      selectedPhoto = null;
      selectedAttachment = null;

      if (photoPreview) {
        photoPreview.innerHTML = '';
      }

      if (attachmentPreview) {
        attachmentPreview.innerHTML = '';
      }

      updateTimePreview();
    };

    if (photoInput) {
      photoInput.addEventListener('change', function (event) {
        const file = event.target.files[0];

        if (!file) {
          selectedPhoto = null;

          if (photoPreview) {
            photoPreview.innerHTML = '';
          }

          return;
        }

        if (!file.type.startsWith('image/')) {
          showAlert(
              config.alertId,
              'Please select an image file.',
              'error'
          );

          event.target.value = '';
          return;
        }

        if (file.size > 15 * 1024 * 1024) {
          showAlert(
              config.alertId,
              'The photo must be smaller than 15 MB.',
              'error'
          );

          event.target.value = '';
          return;
        }

        selectedPhoto = file;

        const reader = new FileReader();

        reader.onload = function (readerEvent) {
          if (!photoPreview) {
            return;
          }

          photoPreview.innerHTML = `
          <img
                  src="${readerEvent.target.result}"
                  alt="Selected event photo preview"
                  style="max-width:160px;max-height:100px;object-fit:cover;border-radius:6px;"
          >
        `;
        };

        reader.readAsDataURL(file);
      });
    }

    if (attachmentInput) {
      attachmentInput.addEventListener('change', function (event) {
        const file = event.target.files[0];

        if (!file) {
          selectedAttachment = null;

          if (attachmentPreview) {
            attachmentPreview.innerHTML = '';
          }

          return;
        }

        if (file.type !== 'application/pdf') {
          showAlert(
              config.alertId,
              'Please select a PDF file for the attachment.',
              'error'
          );

          event.target.value = '';
          return;
        }

        if (file.size > 15 * 1024 * 1024) {
          showAlert(
              config.alertId,
              'The attachment must be smaller than 15 MB.',
              'error'
          );

          event.target.value = '';
          return;
        }

        selectedAttachment = file;

        if (attachmentPreview) {
          attachmentPreview.textContent = 'Selected: ' + file.name;
        }
      });
    }

    form.addEventListener('submit', async function (event) {
      event.preventDefault();

      const formData = new FormData();
      let hasMissingField = false;
      const optionalFields = config.optionalFields || [];

      Object.keys(config.fields).forEach(function (fieldName) {
        const value = getValue(fieldName);

        if (!value && optionalFields.indexOf(fieldName) === -1) {
          hasMissingField = true;
        }

        formData.append(fieldName, value);
      });

      if (hasMissingField) {
        showAlert(
            config.alertId,
            'Please complete all required fields.',
            'error'
        );

        return;
      }

      if (selectedPhoto) {
        formData.append('photo', selectedPhoto);
      }

      if (selectedAttachment) {
        formData.append('attachment', selectedAttachment);
      }

      const submitButton = form.querySelector(
          'button[type="submit"]'
      );

      document.body.classList.add('is-busy');
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Publishing...';
      }

      try {
        const response = await fetch(
            SLNA_CONFIG.API_BASE_URL + config.endpoint,
            {
              method: 'POST',
              headers: {
                Authorization: 'Bearer ' + getToken()
              },
              body: formData
            }
        );

        if (!response.ok) {
          throw new Error(await parseApiError(response));
        }

        showAlert(
            config.alertId,
            config.successMessage,
            'success'
        );

        form.reset();
        if (summaryQuill) summaryQuill.setHtml('');
        selectedPhoto = null;
        selectedAttachment = null;

        if (photoPreview) {
          photoPreview.innerHTML = '';
        }

        if (attachmentPreview) {
          attachmentPreview.innerHTML = '';
        }

        updateTimePreview();

        await loadItems();
      } catch (error) {
        const message = error instanceof TypeError
            ? networkErrorMessage(error)
            : (error.message || 'Could not publish this event.');

        showAlert(config.alertId, message, 'error');
      } finally {
        document.body.classList.remove('is-busy');
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = config.submitLabel;
        }
      }
    });

    if (tableBody) {
      tableBody.addEventListener('click', async function (event) {
        const editButton = event.target.closest('[data-event-edit-id]');

        if (editButton) {
          const eventId = editButton.getAttribute('data-event-edit-id');

          const item = currentItems.find(function (candidate) {
            return String(candidate.id) === String(eventId);
          });

          if (item) {
            openEventEditModal(config, item);
          }

          return;
        }

        const closeRegistrationButton = event.target.closest(
            '[data-event-close-registration-id]'
        );

        if (closeRegistrationButton) {
          const eventId = closeRegistrationButton.getAttribute(
              'data-event-close-registration-id'
          );

          if (!eventId) {
            return;
          }

          const confirmedClose = await showSimpleConfirm({
            title: 'Close Registration',
            message: 'Close registration for this event? Attendees will no longer be able to register.',
            confirmText: 'Close Registration',
            danger: false
          });

          if (!confirmedClose) {
            return;
          }

          try {
            const response = await fetch(
                SLNA_CONFIG.API_BASE_URL +
                config.endpoint +
                '/' +
                encodeURIComponent(eventId) +
                '/status',
                {
                  method: 'PATCH',
                  headers: {
                    Authorization: 'Bearer ' + getToken(),
                    'Content-Type': 'application/json'
                  },
                  body: JSON.stringify({ status: 'Closed' })
                }
            );

            if (!response.ok) {
              throw new Error(await parseApiError(response));
            }

            showAlert(config.alertId, 'Registration closed.', 'success');

            await loadItems();
          } catch (error) {
            const message = error instanceof TypeError
                ? networkErrorMessage(error)
                : (error.message || 'Could not close registration.');

            showAlert(config.alertId, message, 'error');
          }

          return;
        }

        const deleteButton = event.target.closest(
            '[data-event-delete-id]'
        );

        if (!deleteButton) {
          return;
        }

        const eventId = deleteButton.getAttribute(
            'data-event-delete-id'
        );

        if (!eventId) {
          return;
        }

        const eventItem = currentItems.find(function (candidate) {
          return String(candidate.id) === String(eventId);
        });

        openEventDeleteConfirmModal(config, eventItem || {}, eventId);
      });
    }

    loadItems();
  }
  // Helper: turns any fetch/response failure into a clear message for the admin.
  async function parseApiError(res) {
    try {
      const data = await res.json();
      if (data && data.error) return data.error;
    } catch (e) {
      // response wasn't JSON (rare) -- fall through to generic message
    }
    if (res.status === 401) return 'Your session has expired. Please log out and log in again.';
    if (res.status === 413) return 'That file is too large for the server to accept. Please choose a smaller file.';
    return 'Something went wrong (status ' + res.status + '). Please try again.';
  }

  function networkErrorMessage(err) {
    console.error(err);
    return 'Could not reach the server. Please check that the backend is running (npm start in the slna-backend folder) and try again.';
  }

  // ---- News: Type in UI ----
  const typeForm = document.getElementById('type-news-form');
  const typeBodyQuill = createRichTextEditor('type-body-editor', 'type-body');
  initRichTextExpandToggle('type-body-shell', 'type-body-expand');
  let typePhotoFile = null;
  document.getElementById('type-photo-input').addEventListener('change', async function (e) {
    if (e.target.files.length) {
      const prepared = await prepareNewsCoverFile(e.target.files[0], 'type-alert', document.getElementById('type-photo-preview'));
      if (!prepared) { e.target.value = ''; return; }
      typePhotoFile = prepared;
    }
  });

  // Gallery photos become a linked photo album when the news item is published.
  let typeGalleryFiles = [];
  const typeGalleryInput = document.getElementById('type-gallery-input');
  typeGalleryInput.addEventListener('change', async function (e) {
    const files = Array.from(e.target.files);
    const maxSize = (f) => f.type.startsWith('video/') ? 100 * 1024 * 1024 : 15 * 1024 * 1024;
    const oversized = files.filter(f => f.size > maxSize(f));
    const validFiles = files.filter(f => f.size <= maxSize(f));
    if (oversized.length) {
      showAlert('type-alert', oversized.length + ' file(s) are over the size limit (15MB for photos, 100MB for videos) and were not added: ' + oversized.map(f => f.name).join(', '), 'error');
    }
    const compressedFiles = await compressImageFiles(validFiles);
    typeGalleryFiles = typeGalleryFiles.concat(compressedFiles);
    renderTypeGalleryPicker();
    typeGalleryInput.value = '';
  });
  function renderTypeGalleryPicker() {
    const picker = document.getElementById('type-gallery-picker');
    Promise.all(typeGalleryFiles.map(file => new Promise((resolve) => {
      if (file.type.startsWith('video/')) { resolve({ url: URL.createObjectURL(file), isVideo: true }); return; }
      const reader = new FileReader(); reader.onload = (evt) => resolve({ url: evt.target.result, isVideo: false }); reader.readAsDataURL(file);
    }))).then(items => {
      picker.innerHTML = items.map((item, idx) =>
        '<div class="photo-picker-item">' +
        (item.isVideo
          ? '<video src="' + item.url + '" muted></video><span class="media-play-icon">&#9658;</span>'
          : '<img src="' + item.url + '">') +
        '<button type="button" onclick="window._removeTypeGalleryPhoto(' + idx + ')">X</button></div>'
      ).join('');
      const countEl = document.getElementById('type-gallery-count');
      if (countEl) countEl.textContent = typeGalleryFiles.length + ' item(s) selected';
    });
  }
  window._removeTypeGalleryPhoto = function (idx) { typeGalleryFiles.splice(idx, 1); renderTypeGalleryPicker(); };

  function resetTypeNewsForm() {
    typeForm.reset();
    if (typeBodyQuill) typeBodyQuill.setHtml('');
    document.getElementById('type-body-shell').classList.remove('is-fullscreen');
    document.body.classList.remove('rte-fullscreen-active');
    typePhotoFile = null;
    typeGalleryFiles = [];
    document.getElementById('type-photo-preview').innerHTML = '';
    document.getElementById('type-alert').innerHTML = '';
    renderTypeGalleryPicker();
  }

  typeForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const title = document.getElementById('type-title').value.trim();
    const news_type = document.getElementById('type-news-type').value;
    const event_date = document.getElementById('type-date').value;
    const summary = document.getElementById('type-summary').value.trim();
    const body = document.getElementById('type-body').value.trim();
    if (!title || !news_type || !event_date || !body) { showAlert('type-alert', 'Please fill in title, type, date, and content.', 'error'); return; }

    const typeSubmitButton = typeForm.querySelector('button[type="submit"]');
    const typeSubmitLabel = typeSubmitButton ? typeSubmitButton.textContent : '';
    document.body.classList.add('is-busy');
    if (typeSubmitButton) {
      typeSubmitButton.disabled = true;
      typeSubmitButton.textContent = 'Publishing...';
    }

    try {
      const { html: processedBody, files: contentImageFiles } = await extractContentImages(body);

      const formData = new FormData();
      formData.append('title', title);
      formData.append('news_type', news_type);
      formData.append('event_date', event_date);
      formData.append('summary', summary);
      formData.append('body', processedBody);
      if (typePhotoFile) formData.append('photo', typePhotoFile);
      typeGalleryFiles.forEach(file => formData.append('photos', file));
      contentImageFiles.forEach(file => formData.append('content_images', file));

      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/news/typed', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + getToken() },
        body: formData,
      });
      if (!res.ok) { showAlert('type-alert', await parseApiError(res), 'error'); return; }
      showAlert('type-alert', 'News item published.', 'success');
      typeForm.reset(); typePhotoFile = null; typeGalleryFiles = [];
      if (typeBodyQuill) typeBodyQuill.setHtml('');
      document.getElementById('type-photo-preview').innerHTML = '';
      renderTypeGalleryPicker();
      loadAdminNewsTable();
    } catch (err) {
      showAlert('type-alert', networkErrorMessage(err), 'error');
    } finally {
      document.body.classList.remove('is-busy');
      if (typeSubmitButton) {
        typeSubmitButton.disabled = false;
        typeSubmitButton.textContent = typeSubmitLabel;
      }
    }
  });

  // ---- News: Upload File ----
  const fileForm = document.getElementById('file-news-form');
  const fileInput = document.getElementById('file-upload-input');
  const fileDrop = document.getElementById('file-drop-zone');
  const fileNameDisplay = document.getElementById('file-name-display');
  let selectedDocument = null;
  let filePhotoFile = null;

  document.getElementById('file-photo-input').addEventListener('change', async function (e) {
    if (e.target.files.length) {
      const prepared = await prepareNewsCoverFile(e.target.files[0], 'file-alert', document.getElementById('file-photo-preview'));
      if (!prepared) { e.target.value = ''; return; }
      filePhotoFile = prepared;
    }
  });
  fileDrop.addEventListener('click', () => fileInput.click());
  fileDrop.addEventListener('dragover', (e) => { e.preventDefault(); fileDrop.classList.add('dragover'); });
  fileDrop.addEventListener('dragleave', () => fileDrop.classList.remove('dragover'));
  fileDrop.addEventListener('drop', (e) => {
    e.preventDefault(); fileDrop.classList.remove('dragover');
    if (e.dataTransfer.files.length) { fileInput.files = e.dataTransfer.files; handleFileSelect(e.dataTransfer.files[0]); }
  });
  fileInput.addEventListener('change', (e) => { if (e.target.files.length) handleFileSelect(e.target.files[0]); });

  function handleFileSelect(file) {
    if (file.size > 15 * 1024 * 1024) {
      showAlert('file-alert', 'That document is ' + (file.size / (1024*1024)).toFixed(1) + 'MB, which is over the 30MB limit. Please choose a smaller file.', 'error');
      fileInput.value = '';
      return;
    }
    selectedDocument = file;
    fileNameDisplay.textContent = 'Selected: ' + file.name + ' (' + Math.round(file.size / 1024) + ' KB)';
    if (file.type === 'text/plain') {
      const reader = new FileReader();
      reader.onload = (evt) => {
        document.getElementById('file-summary').value = evt.target.result.substring(0, 200);
        document.getElementById('file-body-preview').value = evt.target.result;
      };
      reader.readAsText(file);
    } else {
      document.getElementById('file-body-preview').value = '';
    }
  }

  // Gallery photos become a linked photo album when the news item is published.
  let fileGalleryFiles = [];
  const fileGalleryInput = document.getElementById('file-gallery-input');
  fileGalleryInput.addEventListener('change', async function (e) {
    const files = Array.from(e.target.files);
    const maxSize = (f) => f.type.startsWith('video/') ? 100 * 1024 * 1024 : 15 * 1024 * 1024;
    const oversized = files.filter(f => f.size > maxSize(f));
    const validFiles = files.filter(f => f.size <= maxSize(f));
    if (oversized.length) {
      showAlert('file-alert', oversized.length + ' file(s) are over the size limit (15MB for photos, 100MB for videos) and were not added: ' + oversized.map(f => f.name).join(', '), 'error');
    }
    const compressedFiles = await compressImageFiles(validFiles);
    fileGalleryFiles = fileGalleryFiles.concat(compressedFiles);
    renderFileGalleryPicker();
    fileGalleryInput.value = '';
  });
  function renderFileGalleryPicker() {
    const picker = document.getElementById('file-gallery-picker');
    Promise.all(fileGalleryFiles.map(file => new Promise((resolve) => {
      if (file.type.startsWith('video/')) { resolve({ url: URL.createObjectURL(file), isVideo: true }); return; }
      const reader = new FileReader(); reader.onload = (evt) => resolve({ url: evt.target.result, isVideo: false }); reader.readAsDataURL(file);
    }))).then(items => {
      picker.innerHTML = items.map((item, idx) =>
        '<div class="photo-picker-item">' +
        (item.isVideo
          ? '<video src="' + item.url + '" muted></video><span class="media-play-icon">&#9658;</span>'
          : '<img src="' + item.url + '">') +
        '<button type="button" onclick="window._removeFileGalleryPhoto(' + idx + ')">X</button></div>'
      ).join('');
      const countEl = document.getElementById('file-gallery-count');
      if (countEl) countEl.textContent = fileGalleryFiles.length + ' item(s) selected';
    });
  }
  window._removeFileGalleryPhoto = function (idx) { fileGalleryFiles.splice(idx, 1); renderFileGalleryPicker(); };

  function resetFileNewsForm() {
    fileForm.reset();
    fileNameDisplay.textContent = '';
    selectedDocument = null;
    filePhotoFile = null;
    fileGalleryFiles = [];
    document.getElementById('file-photo-preview').innerHTML = '';
    document.getElementById('file-alert').innerHTML = '';
    renderFileGalleryPicker();
  }

  fileForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!selectedDocument) { showAlert('file-alert', 'Please select a document to upload.', 'error'); return; }
    const title = document.getElementById('file-title').value.trim();
    const news_type = document.getElementById('file-news-type').value;
    const event_date = document.getElementById('file-date').value;
    const summary = document.getElementById('file-summary').value.trim();
    const body = document.getElementById('file-body-preview').value.trim();
    if (!title || !news_type || !event_date) { showAlert('file-alert', 'Please provide a title, type, and date.', 'error'); return; }

    const formData = new FormData();
    formData.append('title', title);
    formData.append('news_type', news_type);
    formData.append('event_date', event_date);
    formData.append('summary', summary);
    formData.append('body', body);
    formData.append('document', selectedDocument);
    if (filePhotoFile) formData.append('photo', filePhotoFile);
    fileGalleryFiles.forEach(file => formData.append('photos', file));

    const fileSubmitButton = fileForm.querySelector('button[type="submit"]');
    const fileSubmitLabel = fileSubmitButton ? fileSubmitButton.textContent : '';
    document.body.classList.add('is-busy');
    if (fileSubmitButton) {
      fileSubmitButton.disabled = true;
      fileSubmitButton.textContent = 'Publishing...';
    }

    try {
      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/news/upload', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + getToken() },
        body: formData,
      });
      if (!res.ok) { showAlert('file-alert', await parseApiError(res), 'error'); return; }
      showAlert('file-alert', 'News item published with attachment.', 'success');
      fileForm.reset(); fileNameDisplay.textContent = ''; selectedDocument = null; filePhotoFile = null; fileGalleryFiles = [];
      document.getElementById('file-photo-preview').innerHTML = '';
      renderFileGalleryPicker();
      loadAdminNewsTable();
    } catch (err) {
      showAlert('file-alert', networkErrorMessage(err), 'error');
    } finally {
      document.body.classList.remove('is-busy');
      if (fileSubmitButton) {
        fileSubmitButton.disabled = false;
        fileSubmitButton.textContent = fileSubmitLabel;
      }
    }
  });

  // ---- Albums ----
  let albumPhotoFiles = [];
  const albumPhotoInput = document.getElementById('album-photo-input');
  albumPhotoInput.addEventListener('change', async function (e) {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;

    const maxSize = (f) => f.type.startsWith('video/') ? 100 * 1024 * 1024 : 15 * 1024 * 1024;
    const oversized = files.filter(f => f.size > maxSize(f));
    if (oversized.length > 0) {
      showAlert('album-alert', oversized.length + ' file(s) are over the size limit (15MB for photos, 100MB for videos) and were not added: ' + oversized.map(f => f.name).join(', '), 'error');
    }
    const validFiles = files.filter(f => f.size <= maxSize(f));
    const compressedFiles = await compressImageFiles(validFiles);

    albumPhotoFiles = albumPhotoFiles.concat(compressedFiles);
    renderAlbumPhotoPicker();
    albumPhotoInput.value = '';
  });

  function renderAlbumPhotoPicker() {
    const picker = document.getElementById('album-photo-picker');
    Promise.all(albumPhotoFiles.map(file => new Promise((resolve) => {
      if (file.type.startsWith('video/')) {
        resolve({ url: URL.createObjectURL(file), isVideo: true });
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => resolve({ url: e.target.result, isVideo: false });
      reader.readAsDataURL(file);
    }))).then((items) => {
      picker.innerHTML = items.map((item, idx) =>
        '<div class="photo-picker-item">' +
        (item.isVideo
          ? '<video src="' + item.url + '" muted preload="metadata"></video><span class="media-play-icon">&#9658;</span>'
          : '<img src="' + item.url + '">') +
        '<button type="button" onclick="window._removeAlbumPhoto(' + idx + ')">X</button></div>'
      ).join('');
      const countEl = document.getElementById('album-photo-count');
      if (countEl) countEl.textContent = albumPhotoFiles.length + ' item(s) selected';
    });
  }
  window._removeAlbumPhoto = function (idx) { albumPhotoFiles.splice(idx, 1); renderAlbumPhotoPicker(); };

  const albumForm = document.getElementById('album-form');
  albumForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const title = document.getElementById('album-title').value.trim();
    const event_date = document.getElementById('album-date').value;
    if (!title || !event_date) { showAlert('album-alert', 'Please provide an album title and date.', 'error'); return; }
    if (albumPhotoFiles.length === 0) { showAlert('album-alert', 'Please add at least one photo or video.', 'error'); return; }

    const formData = new FormData();
    formData.append('title', title);
    formData.append('event_date', event_date);
    albumPhotoFiles.forEach(file => formData.append('photos', file));

    // Uploads now stream to R2 instead of local disk, so a gallery's worth
    // of photos/videos can take a while -- show a busy cursor and disable
    // the button so the admin isn't left wondering if the click registered.
    const submitButton = albumForm.querySelector('button[type="submit"]');
    const originalButtonText = submitButton ? submitButton.textContent : '';
    document.body.classList.add('is-busy');
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = 'Publishing...';
    }

    try {
      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/albums', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + getToken() },
        body: formData,
      });
      if (!res.ok) { showAlert('album-alert', await parseApiError(res), 'error'); return; }
      showAlert('album-alert', 'Photo album "' + title + '" published with ' + albumPhotoFiles.length + ' item(s).', 'success');
      albumForm.reset(); albumPhotoFiles = []; renderAlbumPhotoPicker();
      loadAdminAlbumTable();
    } catch (err) {
      showAlert('album-alert', networkErrorMessage(err), 'error');
    } finally {
      document.body.classList.remove('is-busy');
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = originalButtonText;
      }
    }
  });

  function resetAlbumForm() {
    albumForm.reset();
    albumPhotoFiles = [];
    document.getElementById('album-alert').innerHTML = '';
    renderAlbumPhotoPicker();
  }

  function initMembershipApplications() {
    const membershipPanel = document.getElementById(
        'maintab-membership'
    );

    if (!membershipPanel) {
      return;
    }

    const tbody = document.getElementById(
        'membership-applications-body'
    );

    const searchInput = document.getElementById(
        'membership-search'
    );

    const alertBox = document.getElementById(
        'membership-applications-alert'
    );

    const reviewCard = document.getElementById(
        'membership-review-card'
    );

    const reviewReference = document.getElementById(
        'membership-review-reference'
    );

    const membershipDecisionFields = document.getElementById(
        'membership-decision-fields'
    );

    const membershipAdminNoteGroup = document.getElementById(
        'membership-admin-note-group'
    );

    const membershipReviewActions = document.getElementById(
        'membership-review-actions'
    );

    const membershipNumberError = document.getElementById(
        'membership-number-error'
    );

    const membershipNumberInput = document.getElementById(
        'membership-number'
    );

    const fetchNextMembershipNumberButton = document.getElementById(
        'fetch-next-membership-number'
    );

    const statusNoteInput = document.getElementById(
        'membership-status-note'
    );

    const statusNoteError = document.getElementById(
        'membership-status-note-error'
    );

    const adminNoteInput = document.getElementById(
        'membership-admin-note'
    );

    const refreshButton = document.getElementById(
        'refresh-membership-applications'
    );

    const closeButton = document.getElementById(
        'close-membership-review'
    );

    const approveButton = document.getElementById(
        'approve-membership-application'
    );

    const rejectButton = document.getElementById(
        'reject-membership-application'
    );

    const moreInformationButton = document.getElementById(
        'request-membership-information'
    );

    const informationReceivedButton = document.getElementById(
        'membership-information-received'
    );

    const membershipDeleteAction = document.getElementById(
        'membership-delete-action'
    );

    const deleteApplicationButton = document.getElementById(
        'delete-membership-application'
    );

    const receiptButton = document.getElementById(
        'view-membership-receipt'
    );

    const photoButton = document.getElementById(
        'view-membership-photo'
    );

    const idApplicationPanel = document.getElementById(
        'id-application-admin-panel'
    );

    const idApplicationStatusDisplay = document.getElementById(
        'id-application-status-display'
    );

    const downloadIdApplicationPdfButton = document.getElementById(
        'download-id-application-pdf'
    );

    const downloadIdApplicationPhotoButton = document.getElementById(
        'download-id-application-photo'
    );

    const confirmIdApplicationButton = document.getElementById(
        'confirm-id-application-generation'
    );

    const idConfirmationModal = document.getElementById(
        'id-application-confirm-modal'
    );

    const idConfirmationReference = document.getElementById(
        'id-confirm-modal-reference'
    );

    const cancelIdConfirmationButton = document.getElementById(
        'cancel-id-application-confirmation'
    );

    const confirmIdModalButton = document.getElementById(
        'confirm-id-application-modal'
    );

    const membershipDecisionModal = document.getElementById(
        'membership-decision-confirm-modal'
    );

    const membershipDecisionModalTitle = document.getElementById(
        'membership-decision-modal-title'
    );

    const membershipDecisionModalIntroduction = document.getElementById(
        'membership-decision-modal-introduction'
    );

    const membershipDecisionModalReference = document.getElementById(
        'membership-decision-modal-reference'
    );

    const membershipDecisionModalAction = document.getElementById(
        'membership-decision-modal-action'
    );

    const membershipDecisionModalNumberRow = document.getElementById(
        'membership-decision-modal-number-row'
    );

    const membershipDecisionModalNumber = document.getElementById(
        'membership-decision-modal-number'
    );

    const membershipDecisionModalStatusNoteRow = document.getElementById(
        'membership-decision-modal-status-note-row'
    );

    const membershipDecisionModalStatusNote = document.getElementById(
        'membership-decision-modal-status-note'
    );

    const membershipDecisionModalAdminNoteRow = document.getElementById(
        'membership-decision-modal-admin-note-row'
    );

    const membershipDecisionModalAdminNote = document.getElementById(
        'membership-decision-modal-admin-note'
    );

    const membershipDecisionModalWarning = document.getElementById(
        'membership-decision-modal-warning'
    );

    const cancelMembershipDecisionButton = document.getElementById(
        'cancel-membership-decision-confirmation'
    );

    const confirmMembershipDecisionButton = document.getElementById(
        'confirm-membership-decision-modal'
    );

    let pendingMembershipDecision = null;

    const membershipDecisionHistory =
        document.getElementById(
            'membership-decision-history'
        );

    const readOnlyStatusNote =
        document.getElementById(
            'read-only-status-note'
        );

    const readOnlyAdminNote =
        document.getElementById(
            'read-only-admin-note'
        );

    let applications = [];
    let activeStatus = 'pending';
    let selectedApplication = null;
    let currentPage = 1;
    const APPLICATIONS_PAGE_SIZE = 50;
    const paginationBar = document.getElementById('membership-applications-pagination');

    // Applications in these statuses never became a member -- safe to
    // permanently erase. Approved applications (and the ID Application
    // sub-view, which is just a filter over approved ones) are
    // deliberately left out: those members are deactivated instead, from
    // Member Directory, never deleted.
    const DELETABLE_APPLICATION_STATUSES = ['pending', 'more_information_required', 'rejected'];

    function membershipUrl(path) {
      return SLNA_CONFIG.API_BASE_URL + path;
    }

    function setMembershipMessage(type, message, options) {
      options = options || {};

      alertBox.className = 'alert alert-' + type;
      alertBox.textContent = message;

      if (options.focus) {
        alertBox.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });

        window.setTimeout(function () {
          alertBox.focus();
        }, 350);
      }
    }
    function clearMembershipMessage() {
      alertBox.className = '';
      alertBox.textContent = '';
    }

    function escapeHtml(value) {
      return String(value || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#039;');
    }

    function displayValue(value) {
      if (
          value === null ||
          value === undefined ||
          value === ''
      ) {
        return '—';
      }

      return String(value);
    }

    function formatDate(value) {
      if (!value) {
        return '—';
      }

      const date = new Date(value);

      if (Number.isNaN(date.getTime())) {
        return value;
      }

      return date.toLocaleDateString('en-GB');
    }

    function formatDateTime(value) {
      if (!value) {
        return '—';
      }

      const date = new Date(value);

      if (Number.isNaN(date.getTime())) {
        return value;
      }

      return date.toLocaleString('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short'
      });
    }

    function normalizeApplication(application) {
      return {
        id: application.id,
        referenceNumber:
            application.referenceNumber ||
            application.reference_number,

        applicationStatus:
            application.applicationStatus ||
            application.application_status,

        membershipNumber:
            application.membershipNumber ||
            application.membership_number,

        idApplicationStatus:
            application.idApplicationStatus ||
            application.id_application_status ||
            'pending',

        idApplicationCreatedAt:
            application.idApplicationCreatedAt ||
            application.id_application_created_at ||
            null,

        fullName:
            application.fullName ||
            application.full_name,

        nameWithInitials:
            application.nameWithInitials ||
            application.name_with_initials,

        title: application.title,

        nicNumber:
            application.nicNumber ||
            application.nic_number,

        dateOfBirth:
            application.dateOfBirth ||
            application.date_of_birth,

        sex: application.sex,

        maritalStatus:
            application.maritalStatus ||
            application.marital_status,

        permanentAddress:
            application.permanentAddress ||
            application.permanent_address,

        currentWorkingPlace:
            application.currentWorkingPlace ||
            application.current_working_place,

        officialAddress:
            application.officialAddress ||
            application.official_address,

        mobileNumber:
            application.mobileNumber ||
            application.mobile_number,

        whatsappNumber:
            application.whatsappNumber ||
            application.whatsapp_number,

        residentialNumber:
            application.residentialNumber ||
            application.residential_number,

        officeNumber:
            application.officeNumber ||
            application.office_number,

        emailAddress:
            application.emailAddress ||
            application.email_address,

        slncRegistrationNumber:
            application.slncRegistrationNumber ||
            application.slnc_registration_number,

        slncRegistrationDate:
            application.slncRegistrationDate ||
            application.slnc_registration_date,

        designation: application.designation,

        firstAppointmentDate:
            application.firstAppointmentDate ||
            application.first_appointment_date,

        firstAppointmentPlace:
            application.firstAppointmentPlace ||
            application.first_appointment_place,

        nursingSchool:
            application.nursingSchool ||
            application.nursing_school,

        batch: application.batch,

        higherEducationalQualification:
            application.higherEducationalQualification ||
            application.higher_educational_qualification,

        paymentReference:
            application.paymentReference ||
            application.payment_reference,

        transferDate:
            application.transferDate ||
            application.transfer_date,

        statusNote:
            application.statusNote ||
            application.status_note,

        adminNote:
            application.adminNote ||
            application.admin_note,

        submittedAt:
            application.submittedAt ||
            application.created_at,

        category: application.category || 'LT',
        categoryLabel: ({ LT: 'Lifetime Membership', OM: 'Ordinary Membership', AM: 'Associate Membership' })[application.category || 'LT'],
        studentNumber: application.studentNumber || application.student_number,
        instituteRegistrationDate: application.instituteRegistrationDate || application.institute_registration_date,
        paymentAmount: application.paymentAmount
      };
    }

    async function parseMembershipError(response) {
      try {
        const data = await response.json();

        if (data && (data.message || data.error)) {
          const error = new Error(
              data.message ||
              data.error
          );

          error.field = data.field || null;
          error.status = response.status;

          return error;
        }
      } catch (error) {
        // Use generic message below.
      }

      const error = new Error(
          response.status === 401
              ? 'Your session has expired. Please log in again.'
              : response.status === 403
                  ? 'You do not have permission to manage membership applications.'
                  : 'Membership request failed with status ' +
                  response.status +
                  '.'
      );

      error.status = response.status;

      return error;
    }

    function updateCounts() {
      const statuses = [
        'pending',
        'under_review',
        'more_information_required',
        'approved',
        'rejected'
      ];

      statuses.forEach(function (status) {
        const count = applications.filter(function (application) {
          return application.applicationStatus === status;
        }).length;

        const countElement = document.getElementById(
            status.replace(/_/g, '-') + '-status-count'
        );

        if (countElement) {
          countElement.textContent = count;
        }
      });

      const pendingCount = applications.filter(function (application) {
        return application.applicationStatus === 'pending';
      }).length;

      const pendingBadge = document.getElementById(
          'membership-pending-count'
      );

      if (pendingBadge) {
        pendingBadge.textContent = pendingCount;
      }

      const idApplicationCount = applications.filter(function (application) {
        return (
            application.applicationStatus === 'approved' &&
            application.idApplicationStatus === 'pending'
        );
      }).length;

      const idApplicationCountElement = document.getElementById(
          'id-application-status-count'
      );

      if (idApplicationCountElement) {
        idApplicationCountElement.textContent = idApplicationCount;
      }
    }

    function renderApplications() {
      const searchTerm = (
          searchInput.value || ''
      ).toLowerCase().trim();

      const filtered = applications.filter(function (application) {
        const searchable = [
          application.referenceNumber,
          application.fullName,
          application.nicNumber,
          application.membershipNumber,
          application.slncRegistrationNumber
        ]
            .join(' ')
            .toLowerCase();

        const categoryFilterEl = document.getElementById('membership-category-filter');
        const categoryFilter = categoryFilterEl ? categoryFilterEl.value : '';

        if (categoryFilter && application.category !== categoryFilter) {
          return false;
        }

        const matchesActiveTab =
            activeStatus === 'id_application'
                ? (
                    application.applicationStatus === 'approved' &&
                    application.idApplicationStatus === 'pending'
                )
                : application.applicationStatus === activeStatus;

        return (
            matchesActiveTab &&
            (!searchTerm || searchable.indexOf(searchTerm) !== -1)
        );
      });

      tbody.innerHTML = '';

      if (!filtered.length) {
        tbody.innerHTML =
            '<tr>' +
            '<td colspan="7" class="empty-table-state">' +
            'No ' +
            escapeHtml(activeStatus.replace(/_/g, ' ')) +
            ' membership applications to display.' +
            '</td>' +
            '</tr>';

        renderApplicationsPagination(0, 1, 1);
        return;
      }

      // Pagination is applied here, after the status-tab + search filter,
      // so search always runs against every matching application (not just
      // whatever page happens to be on screen) -- only the *rendering* is
      // paged, to keep the DOM small as the dataset grows.
      const totalPages = Math.max(1, Math.ceil(filtered.length / APPLICATIONS_PAGE_SIZE));

      if (currentPage > totalPages) currentPage = totalPages;
      if (currentPage < 1) currentPage = 1;

      const pageStart = (currentPage - 1) * APPLICATIONS_PAGE_SIZE;
      const pageItems = filtered.slice(pageStart, pageStart + APPLICATIONS_PAGE_SIZE);

      pageItems.forEach(function (application) {
        const row = document.createElement('tr');

        row.innerHTML =
            '<td><strong>' +
            escapeHtml(application.referenceNumber) +
            '</strong></td>' +

            '<td>' +
            escapeHtml(application.fullName) +
            (
                application.membershipNumber
                    ? '<br><span class="admin-muted">' +
                    escapeHtml(application.membershipNumber) +
                    '</span>'
                    : ''
            ) +
            '</td>' +

            '<td>' +
            escapeHtml(({ LT: 'Lifetime (LT)', OM: 'Ordinary (OM)', AM: 'Associate (AM)' })[application.category] || 'Lifetime (LT)') +
            '</td>' +

            '<td>' +
            escapeHtml(application.currentWorkingPlace) +
            '<br>' +
            '<span class="admin-muted">' +
            escapeHtml(application.designation) +
            '</span>' +
            '</td>' +

            '<td>' +
            escapeHtml(formatDateTime(application.submittedAt)) +
            '</td>' +

            '<td>' +
            '<span class="application-status status-' +
            escapeHtml(application.applicationStatus) +
            '">' +
            escapeHtml(
                application.applicationStatus.replace(/_/g, ' ')
            ) +
            '</span>' +
            '</td>' +

            '<td>' +
            '<button ' +
            'type="button" ' +
            'class="btn btn-outline btn-sm" ' +
            'data-review-reference="' +
            escapeHtml(application.referenceNumber) +
            '">' +
            'Review' +
            '</button>' +
            // Delete lives in the review card (with a confirmation), not
            // here, so an application is always looked at before removal.
            '</td>';

        tbody.appendChild(row);
      });

      renderApplicationsPagination(filtered.length, currentPage, totalPages);
    }

    function renderApplicationsPagination(totalCount, page, totalPages) {
      if (!paginationBar) {
        return;
      }

      if (totalCount <= APPLICATIONS_PAGE_SIZE) {
        paginationBar.innerHTML = '';
        return;
      }

      const rangeStart = (page - 1) * APPLICATIONS_PAGE_SIZE + 1;
      const rangeEnd = Math.min(page * APPLICATIONS_PAGE_SIZE, totalCount);

      paginationBar.innerHTML =
          '<button type="button" class="btn btn-outline btn-sm" id="membership-page-prev"' +
          (page <= 1 ? ' disabled' : '') +
          '>&larr; Prev</button>' +
          '<span class="pagination-status">Showing ' + rangeStart + '&ndash;' + rangeEnd +
          ' of ' + totalCount + '</span>' +
          '<button type="button" class="btn btn-outline btn-sm" id="membership-page-next"' +
          (page >= totalPages ? ' disabled' : '') +
          '>Next &rarr;</button>';

      const prevBtn = document.getElementById('membership-page-prev');
      const nextBtn = document.getElementById('membership-page-next');

      if (prevBtn) {
        prevBtn.addEventListener('click', function () {
          currentPage -= 1;
          renderApplications();
        });
      }

      if (nextBtn) {
        nextBtn.addEventListener('click', function () {
          currentPage += 1;
          renderApplications();
        });
      }
    }

    function fillReviewFields(application) {
      reviewCard
          .querySelectorAll('[data-application-field]')
          .forEach(function (field) {
            const key = field.getAttribute(
                'data-application-field'
            );

            let value = application[key];

            if (
                (key === 'slncRegistrationNumber' ||
                    key === 'slncRegistrationDate') &&
                !value
            ) {
              field.textContent = 'Not provided yet';
              return;
            }

            if (
                key === 'dateOfBirth' ||
                key === 'slncRegistrationDate' ||
                key === 'firstAppointmentDate' ||
                key === 'transferDate'
            ) {
              value = formatDate(value);
            }

            if (key === 'applicationStatus') {
              value = value
                  ? value.replace(/_/g, ' ')
                  : '';
            }

            if (
                key === 'membershipNumber' &&
                !value
            ) {
              value = 'Not assigned';
            }

            field.textContent = displayValue(value);
          });
    }

    function updateReviewWorkflowVisibility(application) {
      const membershipStatus =
          application.applicationStatus;

      const openedFromIdApplicationTab =
          activeStatus === 'id_application';

      // More Information and Rejected applications can still be moved on:
      // information received (back to Pending), ask again, or approve.
      const canMakeMembershipDecision =
          !openedFromIdApplicationTab &&
          (
              membershipStatus === 'pending' ||
              membershipStatus === 'under_review' ||
              membershipStatus === 'more_information_required' ||
              membershipStatus === 'rejected'
          );

      const isFollowUpStatus =
          membershipStatus === 'more_information_required' ||
          membershipStatus === 'rejected';

      if (informationReceivedButton) {
        informationReceivedButton.hidden = !isFollowUpStatus;
      }

      if (rejectButton) {
        rejectButton.hidden = membershipStatus === 'rejected';
      }

      // The number is asked for in the Approve popup on these cards, so a
      // short label keeps the four buttons on one row.
      if (approveButton) {
        approveButton.textContent = isFollowUpStatus
            ? 'Approve'
            : 'Approve & Assign Membership Number';
      }

      // Only applications that never became a member can be deleted --
      // approved members are deactivated instead (Member Directory).
      if (membershipDeleteAction) {
        membershipDeleteAction.hidden = !(
            !openedFromIdApplicationTab &&
            DELETABLE_APPLICATION_STATUSES.includes(membershipStatus)
        );
      }

      const showIdApplicationWorkflow =
          openedFromIdApplicationTab &&
          membershipStatus === 'approved';

      const showReadOnlyDecisionHistory =
          membershipStatus === 'more_information_required' ||
          membershipStatus === 'rejected';

      // Pending applications are decided with the fields on the card;
      // More Information / Rejected ones open a popup form per action.
      const decideOnCard =
          canMakeMembershipDecision && !isFollowUpStatus;

      if (membershipDecisionFields) {
        membershipDecisionFields.classList.toggle(
            'workflow-visible',
            decideOnCard
        );
      }

      if (membershipAdminNoteGroup) {
        membershipAdminNoteGroup.classList.toggle(
            'workflow-visible',
            decideOnCard
        );
      }

      if (membershipReviewActions) {
        membershipReviewActions.classList.toggle(
            'workflow-visible',
            canMakeMembershipDecision
        );
      }

      if (idApplicationPanel) {
        idApplicationPanel.classList.toggle(
            'workflow-visible',
            showIdApplicationWorkflow
        );
      }

      renderDecisionHistory(
          application,
          showReadOnlyDecisionHistory
      );

      if (showIdApplicationWorkflow) {
        idApplicationStatusDisplay.textContent =
            application.idApplicationStatus === 'created'
                ? 'ID application created'
                : 'ID application pending';

        idApplicationStatusDisplay.className =
            'application-status ' +
            (
                application.idApplicationStatus === 'created'
                    ? 'status-id_application_created'
                    : 'status-id_application_pending'
            );
      }
    }

    function openReview(application) {
      selectedApplication = application;

      clearMembershipNumberError();
      clearStatusNoteError();
      clearMembershipMessage();

      /*
       * Hide all workflow-specific controls immediately.
       * The visibility function will enable only the correct workflow.
       */
      if (membershipDecisionFields) {
        membershipDecisionFields.classList.remove(
            'workflow-visible'
        );
      }

      if (membershipAdminNoteGroup) {
        membershipAdminNoteGroup.classList.remove(
            'workflow-visible'
        );
      }

      if (membershipReviewActions) {
        membershipReviewActions.classList.remove(
            'workflow-visible'
        );
      }

      if (idApplicationPanel) {
        idApplicationPanel.classList.remove(
            'workflow-visible'
        );
      }

      if (membershipDeleteAction) {
        membershipDeleteAction.hidden = true;
      }

      reviewCard.hidden = false;

      reviewCard.querySelectorAll('[data-review-only-for]').forEach(function (row) {
        row.hidden = row.getAttribute('data-review-only-for') !== application.category;
      });

      const joinedOnGroup = document.getElementById('membership-joined-on-group');
      const joinedOnInput = document.getElementById('membership-joined-on');
      if (joinedOnGroup && joinedOnInput) {
        joinedOnGroup.hidden = application.category === 'LT';
        joinedOnInput.value = application.submittedAt
            ? new Date(application.submittedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' })
            : '';
      }

      reviewReference.textContent =
          application.categoryLabel + ' · ' +
          application.referenceNumber +
          (
              application.membershipNumber
                  ? ' · Membership No: ' + application.membershipNumber
                  : ''
          ) +
          ' · Submitted ' +
          formatDateTime(application.submittedAt) +
          ' · Status: ' +
          application.applicationStatus.replace(/_/g, ' ');

      membershipNumberInput.value =
          application.membershipNumber || '';

      // For More Information / Rejected the earlier note is shown under
      // Decision History; the next decision starts with a fresh note.
      statusNoteInput.value =
          application.applicationStatus === 'more_information_required' ||
          application.applicationStatus === 'rejected'
              ? ''
              : application.statusNote || '';

      adminNoteInput.value =
          application.adminNote || '';

      fillReviewFields(application);

      updateReviewWorkflowVisibility(application);

      // Pending (and the other decision tabs) keep the card under the list;
      // ID Application and Approved open it as a popup (see AdminPopup below).
      const asPopup = activeStatus === 'id_application' || activeStatus === 'approved';
      reviewCard.classList.toggle('is-overlay', asPopup);

      if (asPopup) {
        reviewCard.scrollTop = 0;
      } else {
        reviewCard.scrollIntoView({
          behavior: 'smooth',
          block: 'start'
        });
      }
    }

    async function loadApplications() {
      clearMembershipMessage();

      tbody.innerHTML =
          '<tr>' +
          '<td colspan="7" class="empty-table-state">' +
          'Loading membership applications...' +
          '</td>' +
          '</tr>';

      try {
        const response = await fetch(
            membershipUrl('/membership/admin/applications'),
            {
              headers: {
                Authorization: 'Bearer ' + getToken()
              }
            }
        );

        if (!response.ok) {
          throw await parseMembershipError(response);
        }

        const data = await response.json();

        const source = Array.isArray(data)
            ? data
            : data.applications || [];

        // Manually-added members (see Member Directory -> Newly Accepted
        // -> Add New Member) are inserted already-approved, with no
        // payment receipt or ID photo -- there's nothing for this review
        // workflow to do with them, so they're left out of this tab
        // entirely and only ever shown in Member Directory.
        applications = source
            .filter(function (app) { return !(app.isManualEntry || app.is_manual_entry); })
            .map(normalizeApplication);

        currentPage = 1;
        updateCounts();
        renderApplications();
      } catch (error) {
        applications = [];
        updateCounts();

        tbody.innerHTML =
            '<tr>' +
            '<td colspan="7" class="empty-table-state">' +
            escapeHtml(error.message) +
            '</td>' +
            '</tr>';

        setMembershipMessage(
            'error',
            error.message ||
            'Could not load membership applications.',
            { focus: true }
        );
      }
    }

    function clearMembershipDecisionModal() {
      if (!membershipDecisionModal) {
        return;
      }

      membershipDecisionModal.hidden = true;
      membershipDecisionModal.classList.remove(
          'decision-reject',
          'decision-more-information',
          'decision-approve'
      );

      pendingMembershipDecision = null;
    }

    // Cancel on the confirmation: a decision started from the More
    // Information / Rejected popup goes back to that popup, as typed.
    function cancelMembershipDecision() {
      const fromForm =
          pendingMembershipDecision &&
          pendingMembershipDecision.fromFollowUpForm;
      const status = fromForm ? pendingMembershipDecision.status : null;

      clearMembershipDecisionModal();

      if (fromForm) {
        openFollowUpForm(status, { keepValues: true });
      }
    }

    function decisionLabel(status) {
      const labels = {
        approved: 'Approve Application',
        rejected: 'Reject Application',
        more_information_required:
            'Request More Information'
      };

      return labels[status] || 'Update Application';
    }

    function prepareMembershipDecision(status) {
      clearMembershipNumberError();
      clearStatusNoteError();

      if (!selectedApplication) {
        setMembershipMessage(
            'error',
            'Select an application to review first.',
            { focus: true }
        );
        return;
      }

      if (
          activeStatus === 'id_application' ||
          selectedApplication.applicationStatus === 'approved' ||
          (
              status === 'rejected' &&
              selectedApplication.applicationStatus === 'rejected'
          )
      ) {
        setMembershipMessage(
            'error',
            'This application is read-only in the current workflow.',
            { focus: true }
        );
        return;
      }

      const membershipNumber =
          membershipNumberInput.value.trim();

      const statusNote =
          statusNoteInput.value.trim();

      const adminNote =
          adminNoteInput.value.trim();

      if (
          status === 'approved' &&
          !membershipNumber
      ) {
        showMembershipNumberError(
            'Enter a membership number before approving this application.'
        );
        return;
      }

      if (
          (
              status === 'more_information_required' ||
              status === 'rejected'
          ) &&
          !statusNote
      ) {
        showStatusNoteError(
            status === 'rejected'
                ? 'Applicant Status Note is required before rejecting this application.'
                : 'Applicant Status Note is required before requesting more information.'
        );
        return;
      }

      const joinedOnInput = document.getElementById('membership-joined-on');

      pendingMembershipDecision = {
        status: status,
        membershipNumber: membershipNumber,
        statusNote: statusNote,
        adminNote: adminNote,
        joinedOn: status === 'approved' && selectedApplication.category !== 'LT' && joinedOnInput
            ? joinedOnInput.value
            : null
      };

      openMembershipDecisionModal();
    }

    function openMembershipDecisionModal() {
      if (
          !membershipDecisionModal ||
          !selectedApplication ||
          !pendingMembershipDecision
      ) {
        return;
      }

      const decision = pendingMembershipDecision;
      const isApproval = decision.status === 'approved';
      const isRejection = decision.status === 'rejected';
      const isMoreInformation =
          decision.status === 'more_information_required';

      membershipDecisionModal.classList.remove(
          'decision-reject',
          'decision-more-information',
          'decision-approve'
      );

      if (isRejection) {
        membershipDecisionModal.classList.add(
            'decision-reject'
        );
      } else if (isMoreInformation) {
        membershipDecisionModal.classList.add(
            'decision-more-information'
        );
      } else {
        membershipDecisionModal.classList.add(
            'decision-approve'
        );
      }

      membershipDecisionModalTitle.textContent =
          isApproval
              ? 'Confirm Membership Approval'
              : isRejection
                  ? 'Confirm Application Rejection'
                  : 'Confirm Information Request';

      membershipDecisionModalIntroduction.textContent =
          isApproval
              ? 'Please confirm that you want to approve this membership application and assign the membership number below.'
              : isRejection
                  ? 'Please confirm that you want to reject this membership application.'
                  : 'Please confirm that you want to request additional information from this applicant.';

      membershipDecisionModalReference.textContent =
          selectedApplication.referenceNumber;

      membershipDecisionModalAction.textContent =
          decisionLabel(decision.status);

      membershipDecisionModalNumberRow.hidden =
          !isApproval;

      membershipDecisionModalNumber.textContent =
          decision.membershipNumber || '—';

      membershipDecisionModalStatusNoteRow.hidden =
          !decision.statusNote;

      membershipDecisionModalStatusNote.textContent =
          decision.statusNote || '—';

      membershipDecisionModalAdminNoteRow.hidden =
          !decision.adminNote;

      membershipDecisionModalAdminNote.textContent =
          decision.adminNote || '—';

      membershipDecisionModalWarning.textContent =
          isApproval
              ? 'This will approve the application and assign the membership number. This action cannot be undone from this screen.'
              : isRejection
                  ? 'This will mark the application as rejected. The applicant will see the Applicant Status Note.'
                  : 'This will mark the application as requiring more information. The applicant will see the Applicant Status Note.';

      // Say how long the membership will run.
      if (isApproval) {
        const fmt = function (d) {
          return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
        };
        if (selectedApplication.category === 'LT') {
          membershipDecisionModalWarning.textContent += ' Lifetime membership: valid for life.';
        } else if (decision.joinedOn || selectedApplication.submittedAt) {
          const start = decision.joinedOn ||
              new Date(selectedApplication.submittedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
          const end = (Number(start.slice(0, 4)) + 1) + start.slice(4);
          membershipDecisionModalWarning.textContent += ' ' + selectedApplication.categoryLabel +
              ' from ' + fmt(start) + ' until ' + fmt(end) + '.';
        }
      }

      confirmMembershipDecisionButton.textContent =
          isApproval
              ? 'Confirm Approval'
              : isRejection
                  ? 'Confirm Rejection'
                  : 'Confirm Information Request';

      membershipDecisionModal.hidden = false;

      window.setTimeout(function () {
        confirmMembershipDecisionButton.focus();
      }, 0);
    }

    async function submitMembershipDecision() {
      if (!selectedApplication || !pendingMembershipDecision) {
        clearMembershipDecisionModal();

        setMembershipMessage(
            'error',
            'No membership decision is ready to submit.',
            { focus: true }
        );

        return;
      }

      const referenceNumber =
          selectedApplication.referenceNumber;

      const status =
          pendingMembershipDecision.status;

      const membershipNumber =
          pendingMembershipDecision.membershipNumber;

      const statusNote =
          pendingMembershipDecision.statusNote;

      const adminNote =
          pendingMembershipDecision.adminNote;

      const fromFollowUpForm =
          !!pendingMembershipDecision.fromFollowUpForm;

      confirmMembershipDecisionButton.disabled = true;
      confirmMembershipDecisionButton.textContent =
          'Saving Decision...';

      try {
        const response = await fetch(
            membershipUrl(
                '/membership/admin/applications/' +
                encodeURIComponent(referenceNumber) +
                '/status'
            ),
            {
              method: 'PATCH',
              headers: {
                Authorization: 'Bearer ' + getToken(),
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                status: status,
                membershipNumber: membershipNumber || null,
                statusNote: statusNote || null,
                adminNote: adminNote || null,
                joinedOn: pendingMembershipDecision.joinedOn || null
              })
            }
        );

        if (!response.ok) {
          throw await parseMembershipError(response);
        }

        clearMembershipDecisionModal();
        closeFollowUpForm();

        reviewCard.hidden = true;
        selectedApplication = null;

        // loadApplications() clears the message box as part of its own
        // render, so the success message has to be set *after* it finishes
        // -- setting it before gets wiped out before it's ever seen.
        await loadApplications();

        setMembershipMessage(
            'success',
            referenceNumber +
            ' has been updated to ' +
            status.replace(/_/g, ' ') +
            '.',
            { focus: true }
        );
      } catch (error) {
        if (
            status === 'approved' &&
            error.field === 'membershipNumber'
        ) {
          clearMembershipDecisionModal();

          if (fromFollowUpForm) {
            openFollowUpForm(status, { keepValues: true, keepErrors: true });
            setFollowUpError(followUpNumberError, followUpNumberInput, error.message);
            return;
          }

          showMembershipNumberError(error.message);

          return;
        }

        // Close the modal first -- otherwise the message is set behind its
        // still-open overlay and the admin never actually sees it.
        clearMembershipDecisionModal();

        setMembershipMessage(
            'error',
            error.message ||
            'Could not update the membership application.',
            { focus: true }
        );
      } finally {
        confirmMembershipDecisionButton.disabled = false;
        confirmMembershipDecisionButton.textContent =
            'Confirm Decision';
      }
    }

    async function openProtectedDocument(fileType) {
      if (!selectedApplication) {
        setMembershipMessage(
            'error',
            'Select an application first.'
        );
        return;
      }

      const url = membershipUrl(
          '/membership/admin/applications/' +
          encodeURIComponent(selectedApplication.referenceNumber) +
          '/files/' +
          fileType
      );

      let previewWindow = window.open('', '_blank');

      if (!previewWindow) {
        setMembershipMessage(
            'error',
            'The document could not be opened because the browser blocked the new tab. Please allow pop-ups for this site and try again.'
        );
        return;
      }

      previewWindow.document.write(
          '<!DOCTYPE html>' +
          '<html>' +
          '<head><title>Loading document...</title></head>' +
          '<body style="font-family:Arial,sans-serif;padding:24px;">' +
          '<p>Loading protected document...</p>' +
          '</body>' +
          '</html>'
      );

      try {
        const response = await fetch(url, {
          headers: {
            Authorization: 'Bearer ' + getToken()
          }
        });

        if (!response.ok) {
          const error = await parseMembershipError(response);

          previewWindow.close();

          throw error;
        }

        const fileBlob = await response.blob();
        const fileUrl = URL.createObjectURL(fileBlob);

        previewWindow.location.replace(fileUrl);

        window.setTimeout(function () {
          URL.revokeObjectURL(fileUrl);
        }, 60000);
      } catch (error) {
        if (previewWindow && !previewWindow.closed) {
          previewWindow.close();
        }

        setMembershipMessage(
            'error',
            error.message ||
            'Could not open the protected document.',
            { focus: true }
        );
      }
    }

    document
        .querySelectorAll('[data-membership-status]')
        .forEach(function (button) {
          button.addEventListener('click', function () {
            activeStatus = button.getAttribute(
                'data-membership-status'
            );

            document
                .querySelectorAll('[data-membership-status]')
                .forEach(function (tab) {
                  tab.classList.remove('active');
                });

            button.classList.add('active');

            reviewCard.hidden = true;
            selectedApplication = null;
            currentPage = 1;

            // A status message (e.g. "Membership application deleted.")
            // is about the tab the admin just acted on, not whichever one
            // they switch to next -- leaving it up would misattribute it.
            clearMembershipMessage();

            renderApplications();
          });
        });

    async function handleDeleteApplication(referenceNumber) {
      const application = applications.find(function (item) {
        return item.referenceNumber === referenceNumber;
      });

      if (!application) return;

      const confirmed = await showSimpleConfirm({
        title: 'Delete Membership Application',
        message:
            'Permanently delete the application from ' +
            (application.fullName || 'this applicant') +
            ' (' + application.referenceNumber + ')? ' +
            'This will erase the application record along with its uploaded ' +
            'payment receipt and ID photo from storage. This cannot be undone.',
        confirmText: 'Delete Application'
      });

      if (!confirmed) return;

      try {
        const response = await fetch(
            membershipUrl('/membership/admin/applications/' + encodeURIComponent(referenceNumber)),
            {
              method: 'DELETE',
              headers: { Authorization: 'Bearer ' + getToken() }
            }
        );

        if (!response.ok) {
          throw await parseMembershipError(response);
        }

        if (selectedApplication && selectedApplication.referenceNumber === referenceNumber) {
          reviewCard.hidden = true;
          selectedApplication = null;
        }

        applications = applications.filter(function (item) {
          return item.referenceNumber !== referenceNumber;
        });

        updateCounts();
        renderApplications();

        setMembershipMessage(
            'success',
            'Membership application ' + referenceNumber + ' deleted.',
            { focus: true }
        );
      } catch (error) {
        setMembershipMessage(
            'error',
            error.message || 'Could not delete this application.',
            { focus: true }
        );
      }
    }

    // More Information / Rejected -> the applicant has sent what was asked
    // for: move the application back to Pending so it can be decided again.
    // The earlier message is cleared from the applicant's status check.
    async function handleInformationReceived() {
      if (!selectedApplication) return;

      const application = selectedApplication;
      const earlier = application.applicationStatus === 'rejected'
          ? 'The rejection reason'
          : 'The earlier information request';

      const confirmed = await showSimpleConfirm({
        title: 'Information Received?',
        message:
            application.referenceNumber + ' (' +
            (application.fullName || 'this applicant') +
            ') moves back to Pending so it can be approved or rejected. ' +
            earlier + ' will be cleared from the applicant\'s status check. ' +
            'No email is sent.',
        confirmText: 'Move to Pending',
        danger: false
      });

      if (!confirmed) return;

      informationReceivedButton.disabled = true;

      try {
        const response = await fetch(
            membershipUrl(
                '/membership/admin/applications/' +
                encodeURIComponent(application.referenceNumber) +
                '/status'
            ),
            {
              method: 'PATCH',
              headers: {
                Authorization: 'Bearer ' + getToken(),
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                status: 'pending',
                statusNote: null,
                adminNote: adminNoteInput.value.trim() || null
              })
            }
        );

        if (!response.ok) {
          throw await parseMembershipError(response);
        }

        reviewCard.hidden = true;
        selectedApplication = null;

        await loadApplications();

        setMembershipMessage(
            'success',
            application.referenceNumber + ' has been moved back to Pending.',
            { focus: true }
        );
      } catch (error) {
        setMembershipMessage(
            'error',
            error.message || 'Could not update the membership application.',
            { focus: true }
        );
      } finally {
        informationReceivedButton.disabled = false;
      }
    }

    if (informationReceivedButton) {
      informationReceivedButton.addEventListener('click', handleInformationReceived);
    }

    if (deleteApplicationButton) {
      deleteApplicationButton.addEventListener('click', function () {
        if (selectedApplication) {
          handleDeleteApplication(selectedApplication.referenceNumber);
        }
      });
    }

    tbody.addEventListener('click', function (event) {
      const reviewButton = event.target.closest(
          '[data-review-reference]'
      );

      if (!reviewButton) {
        return;
      }

      const referenceNumber = reviewButton.getAttribute(
          'data-review-reference'
      );

      const application = applications.find(function (item) {
        return item.referenceNumber === referenceNumber;
      });

      if (application) {
        openReview(application);
      }
    });

    searchInput.addEventListener('input', function () {
      currentPage = 1;
      renderApplications();
    });

    const categoryFilterSelect = document.getElementById('membership-category-filter');
    if (categoryFilterSelect) {
      categoryFilterSelect.addEventListener('change', function () {
        currentPage = 1;
        renderApplications();
      });
    }

    refreshButton.addEventListener('click', function () {
      loadApplications();
    });

    closeButton.addEventListener('click', function () {
      reviewCard.hidden = true;
      selectedApplication = null;

      membershipNumberInput.value = '';
      statusNoteInput.value = '';
      adminNoteInput.value = '';

      clearMembershipNumberError();
      clearStatusNoteError();
      clearMembershipMessage();

      if (membershipDecisionHistory) {
        membershipDecisionHistory.hidden = true;
      }

      if (membershipDeleteAction) {
        membershipDeleteAction.hidden = true;
      }

      [
        membershipDecisionFields,
        membershipAdminNoteGroup,
        membershipReviewActions,
        idApplicationPanel
      ].forEach(function (element) {
        if (element) {
          element.classList.remove('workflow-visible');
        }
      });
    });

    // ---- Popup form for More Information / Rejected review cards ----
    const followUpModal = document.getElementById('membership-followup-modal');
    const followUpTitle = document.getElementById('membership-followup-title');
    const followUpIntro = document.getElementById('membership-followup-intro');
    const followUpNumberGroup = document.getElementById('membership-followup-number-group');
    const followUpNumberInput = document.getElementById('membership-followup-number');
    const followUpNumberError = document.getElementById('membership-followup-number-error');
    const followUpFetchNextButton = document.getElementById('membership-followup-fetch-next');
    const followUpNoteLabel = document.getElementById('membership-followup-status-note-label');
    const followUpNoteInput = document.getElementById('membership-followup-status-note');
    const followUpNoteHint = document.getElementById('membership-followup-status-note-hint');
    const followUpNoteError = document.getElementById('membership-followup-status-note-error');
    const followUpAdminNoteInput = document.getElementById('membership-followup-admin-note');
    const followUpContinueButton = document.getElementById('continue-membership-followup');
    const followUpCancelButton = document.getElementById('cancel-membership-followup');

    let followUpStatus = null;

    function isFollowUpApplication(application) {
      return !!application && (
          application.applicationStatus === 'more_information_required' ||
          application.applicationStatus === 'rejected'
      );
    }

    function setFollowUpError(errorEl, inputEl, message) {
      errorEl.textContent = message || '';
      errorEl.classList.toggle('is-visible', !!message);
      inputEl.classList.toggle('input-error', !!message);

      if (message) {
        inputEl.setAttribute('aria-invalid', 'true');
        inputEl.focus();
      } else {
        inputEl.removeAttribute('aria-invalid');
      }
    }

    function closeFollowUpForm() {
      if (followUpModal) followUpModal.hidden = true;
      followUpStatus = null;
    }

    function openFollowUpForm(status, options) {
      options = options || {};

      if (!followUpModal || !selectedApplication) return;

      const application = selectedApplication;
      const isApproval = status === 'approved';
      const isRejection = status === 'rejected';
      const name = application.fullName || 'the applicant';

      followUpStatus = status;

      followUpTitle.textContent = isApproval
          ? 'Approve Application'
          : isRejection
              ? 'Reject Application'
              : 'Request More Information';

      followUpIntro.textContent = isApproval
          ? application.referenceNumber + ' (' + name + ') will be approved and ' +
            'emailed their membership number.'
          : isRejection
              ? application.referenceNumber + ' (' + name + ') will be told the ' +
                'application was not approved, with your reason, by email.'
              : application.referenceNumber + ' (' + name + ') will be emailed ' +
                'your request and asked to reply to the secretary.';

      followUpNumberGroup.hidden = !isApproval;

      // Ordinary / Associate: when the 12 months start (default: submitted date).
      const followUpJoinedGroup = document.getElementById('membership-followup-joined-on-group');
      const followUpJoinedInput = document.getElementById('membership-followup-joined-on');
      if (followUpJoinedGroup && followUpJoinedInput) {
        followUpJoinedGroup.hidden = !isApproval || application.category === 'LT';
        if (!options.keepValues) {
          followUpJoinedInput.value = application.submittedAt
              ? new Date(application.submittedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' })
              : '';
        }
      }

      if (!options.keepValues) {
        followUpNumberInput.value = application.membershipNumber || '';
        followUpNoteInput.value = '';
        followUpAdminNoteInput.value = application.adminNote || '';
      }

      followUpNoteLabel.textContent = isApproval
          ? 'Applicant Status Note (optional)'
          : isRejection
              ? 'Reason (shown to the applicant)'
              : 'What do you need from the applicant?';

      followUpNoteHint.textContent = isApproval
          ? 'Shown on the applicant\'s status check.'
          : 'Shown on the applicant\'s status check and included in the email.';

      followUpContinueButton.textContent = isApproval
          ? 'Approve'
          : isRejection
              ? 'Reject Application'
              : 'Send Request';

      followUpContinueButton.className =
          'btn ' + (isRejection ? 'btn-danger' : 'btn-primary');

      if (!options.keepErrors) {
        setFollowUpError(followUpNumberError, followUpNumberInput, '');
        setFollowUpError(followUpNoteError, followUpNoteInput, '');
      }

      followUpModal.hidden = false;

      if (!options.keepErrors) {
        window.setTimeout(function () {
          (isApproval ? followUpNumberInput : followUpNoteInput).focus();
        }, 0);
      }
    }

    function continueFollowUpForm() {
      if (!followUpStatus || !selectedApplication) return;

      const status = followUpStatus;
      const membershipNumber = followUpNumberInput.value.trim();
      const statusNote = followUpNoteInput.value.trim();
      const adminNote = followUpAdminNoteInput.value.trim();

      setFollowUpError(followUpNumberError, followUpNumberInput, '');
      setFollowUpError(followUpNoteError, followUpNoteInput, '');

      if (status === 'approved' && !membershipNumber) {
        setFollowUpError(
            followUpNumberError,
            followUpNumberInput,
            'Enter a membership number, or use Fetch Next.'
        );
        return;
      }

      if (status !== 'approved' && !statusNote) {
        setFollowUpError(
            followUpNoteError,
            followUpNoteInput,
            status === 'rejected'
                ? 'A reason is required before rejecting this application.'
                : 'Say what information is needed from the applicant.'
        );
        return;
      }

      // Hide the form (keeping what was typed) and show the usual
      // confirmation; Confirm there saves and sends the email.
      followUpModal.hidden = true;

      pendingMembershipDecision = {
        status: status,
        membershipNumber: status === 'approved' ? membershipNumber : '',
        statusNote: statusNote,
        adminNote: adminNote,
        joinedOn: status === 'approved' && selectedApplication.category !== 'LT'
            ? (document.getElementById('membership-followup-joined-on') || {}).value || null
            : null,
        fromFollowUpForm: true
      };

      openMembershipDecisionModal();
    }

    if (followUpModal) {
      followUpContinueButton.addEventListener('click', continueFollowUpForm);
      followUpCancelButton.addEventListener('click', closeFollowUpForm);
      followUpModal
          .querySelector('.admin-confirm-backdrop')
          .addEventListener('click', closeFollowUpForm);

      followUpFetchNextButton.addEventListener('click', async function () {
        followUpFetchNextButton.disabled = true;
        setFollowUpError(followUpNumberError, followUpNumberInput, '');

        try {
          followUpNumberInput.value = await fetchNextMembershipNumber(
              selectedApplication ? selectedApplication.category : null
          );
        } catch (error) {
          setFollowUpError(
              followUpNumberError,
              followUpNumberInput,
              error.message || 'Could not fetch the next membership number.'
          );
        } finally {
          followUpFetchNextButton.disabled = false;
        }
      });

      document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && !followUpModal.hidden) {
          closeFollowUpForm();
        }
      });
    }

    function decide(status) {
      if (isFollowUpApplication(selectedApplication) && activeStatus !== 'id_application') {
        openFollowUpForm(status);
        return;
      }

      prepareMembershipDecision(status);
    }

    approveButton.addEventListener('click', function () {
      decide('approved');
    });

    rejectButton.addEventListener('click', function () {
      decide('rejected');
    });

    moreInformationButton.addEventListener('click', function () {
      decide('more_information_required');
    });

    receiptButton.addEventListener('click', function () {
      openProtectedDocument('receipt');
    });

    photoButton.addEventListener('click', function () {
      openProtectedDocument('photo');
    });

    if (cancelIdConfirmationButton) {
      cancelIdConfirmationButton.addEventListener(
          'click',
          closeIdConfirmationModal
      );
    }

    if (confirmIdModalButton) {
      confirmIdModalButton.addEventListener(
          'click',
          submitIdApplicationConfirmation
      );
    }

    if (idConfirmationModal) {
      idConfirmationModal
          .querySelector('.admin-confirm-backdrop')
          .addEventListener(
              'click',
              closeIdConfirmationModal
          );
    }

    statusNoteInput.addEventListener('input', function () {
      clearStatusNoteError();
      clearMembershipMessage();
    });

    if (statusNoteInput) {
      statusNoteInput.addEventListener('input', function () {
        clearStatusNoteError();
        clearMembershipMessage();
      });
    }

    if (cancelMembershipDecisionButton) {
      cancelMembershipDecisionButton.addEventListener(
          'click',
          cancelMembershipDecision
      );
    }

    if (confirmMembershipDecisionButton) {
      confirmMembershipDecisionButton.addEventListener(
          'click',
          submitMembershipDecision
      );
    }

    if (membershipDecisionModal) {
      const decisionBackdrop =
          membershipDecisionModal.querySelector(
              '.admin-confirm-backdrop'
          );

      if (decisionBackdrop) {
        decisionBackdrop.addEventListener(
            'click',
            cancelMembershipDecision
        );
      }
    }

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') {
        return;
      }

      if (
          idConfirmationModal &&
          !idConfirmationModal.hidden
      ) {
        closeIdConfirmationModal();
      }

      if (
          membershipDecisionModal &&
          !membershipDecisionModal.hidden
      ) {
        cancelMembershipDecision();
      }
    });

    loadApplications();

    if (downloadIdApplicationPdfButton) {
      downloadIdApplicationPdfButton.addEventListener(
          'click',
          function () {
            downloadIdApplicationPdf();
          }
      );
    }

    if (downloadIdApplicationPhotoButton) {
      downloadIdApplicationPhotoButton.addEventListener(
          'click',
          function () {
            downloadIdApplicationPhoto();
          }
      );
    }

    if (confirmIdApplicationButton) {
      confirmIdApplicationButton.addEventListener(
          'click',
          function (event) {
            event.preventDefault();
            openIdConfirmationModal();
          }
      );
    }

    function buildIdFileBaseName(application) {
      return (
        'SLNA-' +
        application.membershipNumber +
        '-' +
        String(
            application.nameWithInitials ||
            application.fullName
        )
            .replace(/\./g, '')
            .trim()
            .replace(/\s+/g, '-')
      );
    }

    async function downloadIdApplicationPdf() {
      if (!selectedApplication) {
        setMembershipMessage(
            'error',
            'Select an application first.'
        );
        return;
      }

      if (
          selectedApplication.applicationStatus !==
          'approved'
      ) {
        setMembershipMessage(
            'error',
            'The membership application must be approved before the ID application PDF can be generated.'
        );
        return;
      }

      if (!selectedApplication.membershipNumber) {
        setMembershipMessage(
            'error',
            'A membership number must be assigned before generating the ID application PDF.'
        );
        return;
      }

      const url = membershipUrl(
          '/membership/admin/applications/' +
          encodeURIComponent(
              selectedApplication.referenceNumber
          ) +
          '/id-application.pdf'
      );

      let downloadWindow = window.open('', '_blank');

      if (!downloadWindow) {
        setMembershipMessage(
            'error',
            'The browser blocked the PDF window. Please allow pop-ups for this site.'
        );
        return;
      }

      downloadWindow.document.write(
          '<!DOCTYPE html>' +
          '<html><body style="font-family:Arial;padding:24px;">' +
          '<p>Generating ID application PDF...</p>' +
          '</body></html>'
      );

      try {
        const response = await fetch(url, {
          headers: {
            Authorization: 'Bearer ' + getToken()
          }
        });

        if (!response.ok) {
          throw await parseMembershipError(response);
        }

        const pdfBlob = await response.blob();
        const pdfUrl = URL.createObjectURL(pdfBlob);

        const link = downloadWindow.document.createElement('a');
        link.href = pdfUrl;
        link.download =
            buildIdFileBaseName(selectedApplication) +
            '-ID-Application.pdf';

        downloadWindow.document.body.appendChild(link);
        link.click();

        downloadWindow.document.body.innerHTML =
            '<p>Download started. You may close this window.</p>';

        window.setTimeout(function () {
          URL.revokeObjectURL(pdfUrl);
        }, 60000);
      } catch (error) {
        if (!downloadWindow.closed) {
          downloadWindow.close();
        }

        setMembershipMessage(
            'error',
            error.message ||
            'Could not generate the ID application PDF.',
            { focus: true }
        );
      }
    }

    async function downloadIdApplicationPhoto() {
      if (!selectedApplication) {
        setMembershipMessage(
            'error',
            'Select an application first.'
        );
        return;
      }

      if (
          selectedApplication.applicationStatus !==
          'approved'
      ) {
        setMembershipMessage(
            'error',
            'The membership application must be approved before the ID photograph can be downloaded.'
        );
        return;
      }

      if (!selectedApplication.membershipNumber) {
        setMembershipMessage(
            'error',
            'A membership number must be assigned before downloading the ID photograph.'
        );
        return;
      }

      const url = membershipUrl(
          '/membership/admin/applications/' +
          encodeURIComponent(
              selectedApplication.referenceNumber
          ) +
          '/id-photo'
      );

      try {
        const response = await fetch(url, {
          headers: {
            Authorization: 'Bearer ' + getToken()
          }
        });

        if (!response.ok) {
          throw await parseMembershipError(response);
        }

        const photoBlob = await response.blob();
        const photoUrl = URL.createObjectURL(photoBlob);

        const filename =
            buildIdFileBaseName(selectedApplication) +
            '-ID-Photo.jpg';

        const link = document.createElement('a');
        link.href = photoUrl;
        link.download = filename;

        document.body.appendChild(link);
        link.click();
        link.remove();

        window.setTimeout(function () {
          URL.revokeObjectURL(photoUrl);
        }, 60000);
      } catch (error) {
        setMembershipMessage(
            'error',
            error.message ||
            'Could not download the ID photograph.',
            { focus: true }
        );
      }
    }

    function closeIdConfirmationModal() {
      if (!idConfirmationModal) {
        return;
      }

      idConfirmationModal.hidden = true;
    }

    function openIdConfirmationModal() {
      if (!selectedApplication) {
        setMembershipMessage(
            'error',
            'Select an application first.'
        );
        return;
      }

      if (
          selectedApplication.applicationStatus !==
          'approved'
      ) {
        setMembershipMessage(
            'error',
            'Only approved membership applications can have an ID application created.'
        );
        return;
      }

      if (
          selectedApplication.idApplicationStatus ===
          'created'
      ) {
        setMembershipMessage(
            'error',
            'The ID application has already been confirmed as created.'
        );
        return;
      }

      idConfirmationReference.textContent =
          selectedApplication.referenceNumber;

      idConfirmationModal.hidden = false;
      confirmIdModalButton.focus();
    }

    async function submitIdApplicationConfirmation() {
      if (!selectedApplication) {
        closeIdConfirmationModal();

        setMembershipMessage(
            'error',
            'Select an application first.'
        );

        return;
      }

      confirmIdModalButton.disabled = true;
      confirmIdModalButton.textContent =
          'Confirming...';

      try {
        const response = await fetch(
            membershipUrl(
                '/membership/admin/applications/' +
                encodeURIComponent(
                    selectedApplication.referenceNumber
                ) +
                '/id-application'
            ),
            {
              method: 'PATCH',
              headers: {
                Authorization: 'Bearer ' + getToken(),
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({})
            }
        );

        if (!response.ok) {
          throw await parseMembershipError(response);
        }

        const data = await response.json();

        closeIdConfirmationModal();

        reviewCard.hidden = true;
        selectedApplication = null;

        // loadApplications() clears the message box as part of its own
        // render, so the success message has to be set *after* it finishes
        // -- setting it before gets wiped out before it's ever seen.
        await loadApplications();

        setMembershipMessage(
            'success',
            data.message ||
            'ID application generation has been confirmed.',
            { focus: true }
        );
      } catch (error) {
        // Close the modal first -- otherwise the message is set behind its
        // still-open overlay and the admin never actually sees it.
        closeIdConfirmationModal();

        setMembershipMessage(
            'error',
            error.message ||
            'Could not confirm ID application generation.',
            { focus: true }
        );
      } finally {
        confirmIdModalButton.disabled = false;
        confirmIdModalButton.textContent =
            'Confirm ID Application Generated';
      }
    }

    if (idConfirmationModal) {
      const backdrop = idConfirmationModal.querySelector(
          '.admin-confirm-backdrop'
      );

      if (backdrop) {
        backdrop.addEventListener(
            'click',
            closeIdConfirmationModal
        );
      }
    }

    membershipNumberInput.addEventListener('input', function () {
      clearMembershipNumberError();
      clearMembershipMessage();
    });

    if (fetchNextMembershipNumberButton) {
      fetchNextMembershipNumberButton.addEventListener(
          'click',
          async function () {
            clearMembershipNumberError();
            clearMembershipMessage();

            fetchNextMembershipNumberButton.disabled = true;

            try {
              membershipNumberInput.value =
                  await fetchNextMembershipNumber(
                      selectedApplication ? selectedApplication.category : null
                  );
            } catch (error) {
              showMembershipNumberError(
                  error.message ||
                  'Could not fetch the next membership number.'
              );
            } finally {
              fetchNextMembershipNumberButton.disabled = false;
            }
          }
      );
    }

    function clearMembershipNumberError() {
      if (membershipNumberError) {
        membershipNumberError.textContent = '';
        membershipNumberError.classList.remove('is-visible');
      }

      if (membershipNumberInput) {
        membershipNumberInput.classList.remove('input-error');
        membershipNumberInput.removeAttribute('aria-invalid');
      }
    }

    function showMembershipNumberError(message) {
      if (membershipNumberError) {
        membershipNumberError.textContent = message;
        membershipNumberError.classList.add('is-visible');
      }

      if (membershipNumberInput) {
        membershipNumberInput.classList.add('input-error');
        membershipNumberInput.setAttribute('aria-invalid', 'true');

        membershipNumberInput.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });

        window.setTimeout(function () {
          membershipNumberInput.focus();
        }, 350);
      }
    }

    function renderDecisionHistory(
        application,
        visible
    ) {
      if (!membershipDecisionHistory) {
        return;
      }

      membershipDecisionHistory.hidden = !visible;

      if (!visible) {
        return;
      }

      if (readOnlyStatusNote) {
        readOnlyStatusNote.textContent =
            application.statusNote || 'No applicant status note recorded.';
      }

      if (readOnlyAdminNote) {
        readOnlyAdminNote.textContent =
            application.adminNote || 'No internal admin note recorded.';
      }
    }

    function clearStatusNoteError() {
      if (statusNoteError) {
        statusNoteError.textContent = '';
        statusNoteError.classList.remove('is-visible');
      }

      if (statusNoteInput) {
        statusNoteInput.classList.remove('input-error');
        statusNoteInput.removeAttribute('aria-invalid');
      }
    }

    function showStatusNoteError(message) {
      if (statusNoteError) {
        statusNoteError.textContent = message;
        statusNoteError.classList.add('is-visible');
      }

      if (statusNoteInput) {
        statusNoteInput.classList.add('input-error');
        statusNoteInput.setAttribute('aria-invalid', 'true');

        statusNoteInput.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });

        window.setTimeout(function () {
          statusNoteInput.focus();
        }, 350);
      }
    }
  }
});

// Shared by the Pending Review decision panel and the Member Directory
// "Add New Member" form -- both fill a membership number field from the
// same suggested-next-number lookup, then leave it editable so the admin
// can override it.
async function fetchNextMembershipNumber(category) {
  const response = await fetch(
      SLNA_CONFIG.API_BASE_URL + '/membership/admin/next-membership-number' +
      (category ? '?category=' + encodeURIComponent(category) : ''),
      {
        headers: {
          Authorization: 'Bearer ' + getToken()
        }
      }
  );

  const data = await response.json().catch(function () {
    return null;
  });

  if (!response.ok) {
    throw new Error(
        (data && data.message) ||
        'Could not fetch the next membership number.'
    );
  }

  return data.membershipNumber;
}

function showAlert(elId, message, type) {
  const el = document.getElementById(elId);

  if (!el) return;

  el.innerHTML = '<div class="alert alert-' + type + '">' + message + '</div>';

  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  if (!el.hasAttribute('aria-live')) el.setAttribute('aria-live', 'polite');

  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  window.setTimeout(() => { el.focus({ preventScroll: true }); }, 300);

  clearTimeout(el._alertTimeout);
  el._alertTimeout = setTimeout(() => { el.innerHTML = ''; }, 6000);
}

async function loadAdminNewsTable() {
  const tbody = document.getElementById('news-table-body');
  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/news');
    if (!res.ok) throw new Error('bad status');
    const items = await res.json();
    if (items.length === 0) { tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#888;">No news items yet.</td></tr>'; return; }
    const apiOrigin = SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');
    tbody.innerHTML = items.map(item => {
      const badgeClass = item.source === 'file' ? 'badge-file' : 'badge-typed';
      const badgeLabel = item.source === 'file' ? 'FILE UPLOAD' : 'TYPED';
      const thumb = !item.photo_url ? '-'
          : isVideoUrl(item.photo_url)
              ? '<video src="' + apiOrigin + item.photo_url + '" class="thumb-preview" style="width:40px;height:40px;object-fit:cover;" muted preload="metadata"></video>'
              : '<img src="' + apiOrigin + item.photo_url + '" class="thumb-preview" style="width:40px;height:40px;">';
      const gallery = item.album_id
          ? '<a href="album.html?id=' + item.album_id + '" target="_blank" rel="noopener">View Album</a>'
          : '-';
      return '<tr><td>' + thumb + '</td><td>' + item.title + '</td><td>' + (item.news_type || '-') + '</td><td>' + item.event_date + '</td><td><span class="badge-source ' + badgeClass + '">' + badgeLabel + '</span></td><td>' + gallery + '</td><td><button class="btn btn-outline btn-sm" onclick="handleEditNews(' + item.id + ')">Edit</button> <button class="btn btn-danger btn-sm" onclick="handleDeleteNews(' + item.id + ')">Delete</button></td></tr>';
    }).join('');
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:#c0392b;">Could not load news. Is the backend server running?</td></tr>';
  }
}

async function handleDeleteNews(id) {
  const confirmed = await showSimpleConfirm({
    title: 'Delete News Item',
    message: 'Are you sure you want to delete this news item? This action cannot be undone.',
    confirmText: 'Delete News Item'
  });
  if (!confirmed) return;
  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/news/' + id, {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + getToken() },
    });
    if (!res.ok) {
      showAlert('news-table-alert', 'Could not delete this item. It may have already been removed.', 'error');
      return;
    }
    showAlert('news-table-alert', 'News item deleted.', 'success');
    loadAdminNewsTable();
  } catch (err) {
    console.error(err);
    showAlert('news-table-alert', 'Could not reach the server. Please check that the backend is running (npm start in the slna-backend folder) and try again.', 'error');
  }
}

// ---- News: Edit ----
let editNewsCurrentItem = null;
let editNewsPhotoFile = null;
let editNewsGalleryFiles = [];
let editNewsQuill = null;

async function handleEditNews(id) {
  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/news/' + id);
    if (!res.ok) throw new Error('bad status');
    const item = await res.json();
    const apiOrigin = SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');

    editNewsCurrentItem = item;
    editNewsPhotoFile = null;
    editNewsGalleryFiles = [];

    document.getElementById('edit-news-alert').innerHTML = '';
    document.getElementById('edit-news-reference').textContent = 'Editing: ' + item.title;
    document.getElementById('edit-news-title').value = item.title || '';
    document.getElementById('edit-news-type').value = item.news_type || '';
    document.getElementById('edit-news-date').value = (item.event_date || '').slice(0, 10);
    document.getElementById('edit-news-summary').value = item.summary || '';
    if (editNewsQuill) editNewsQuill.setHtml(item.body || '');
    else document.getElementById('edit-news-body').value = item.body || '';

    document.getElementById('edit-news-current-photo').innerHTML = !item.photo_url
        ? 'No cover photo or video set.'
        : isVideoUrl(item.photo_url)
            ? '<video src="' + apiOrigin + item.photo_url + '" class="thumb-preview" style="width:140px;height:80px;object-fit:cover;" muted controls preload="metadata"></video>'
            : '<img src="' + apiOrigin + item.photo_url + '" class="thumb-preview" style="width:80px;height:80px;">';
    document.getElementById('edit-news-photo-preview').innerHTML = '';
    document.getElementById('edit-news-photo-input').value = '';

    document.getElementById('edit-news-current-album').innerHTML = item.album_id
        ? 'Current album: <a href="album.html?id=' + item.album_id + '" target="_blank" rel="noopener">' +
        (item.photos ? item.photos.length : '?') + ' item(s) &mdash; view</a>'
        : 'No album linked to this news item yet.';

    document.getElementById('edit-news-override-album').checked = false;
    document.getElementById('edit-news-gallery-section').style.display = 'none';
    document.getElementById('edit-news-gallery-input').value = '';
    renderEditNewsGalleryPicker();

    const card = document.getElementById('edit-news-card');
    card.hidden = false;
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    console.error(err);
    showAlert('news-table-alert', 'Could not load this news item for editing.', 'error');
  }
}

function closeEditNewsCard() {
  document.getElementById('edit-news-card').hidden = true;
  document.getElementById('edit-news-body-shell').classList.remove('is-fullscreen');
  document.body.classList.remove('rte-fullscreen-active');
  editNewsCurrentItem = null;
}

function renderEditNewsGalleryPicker() {
  const picker = document.getElementById('edit-news-gallery-picker');
  Promise.all(editNewsGalleryFiles.map(file => new Promise((resolve) => {
    if (file.type.startsWith('video/')) { resolve({ url: URL.createObjectURL(file), isVideo: true }); return; }
    const reader = new FileReader(); reader.onload = (evt) => resolve({ url: evt.target.result, isVideo: false }); reader.readAsDataURL(file);
  }))).then(items => {
    picker.innerHTML = items.map((item, idx) =>
      '<div class="photo-picker-item">' +
      (item.isVideo
        ? '<video src="' + item.url + '" muted></video><span class="media-play-icon">&#9658;</span>'
        : '<img src="' + item.url + '">') +
      '<button type="button" onclick="window._removeEditNewsGalleryPhoto(' + idx + ')">X</button></div>'
    ).join('');
    const countEl = document.getElementById('edit-news-gallery-count');
    if (countEl) countEl.textContent = editNewsGalleryFiles.length + ' item(s) selected';
  });
}
window._removeEditNewsGalleryPhoto = function (idx) { editNewsGalleryFiles.splice(idx, 1); renderEditNewsGalleryPicker(); };

function initEditNewsForm() {
  const form = document.getElementById('edit-news-form');
  editNewsQuill = createRichTextEditor('edit-news-body-editor', 'edit-news-body');
  initRichTextExpandToggle('edit-news-body-shell', 'edit-news-body-expand');
  const closeButton = document.getElementById('close-edit-news');
  const cancelButton = document.getElementById('edit-news-cancel');
  const photoInput = document.getElementById('edit-news-photo-input');
  const overrideCheckbox = document.getElementById('edit-news-override-album');
  const gallerySection = document.getElementById('edit-news-gallery-section');
  const galleryInput = document.getElementById('edit-news-gallery-input');

  closeButton.addEventListener('click', closeEditNewsCard);
  if (cancelButton) cancelButton.addEventListener('click', closeEditNewsCard);

  photoInput.addEventListener('change', async function (e) {
    if (e.target.files.length) {
      const prepared = await prepareNewsCoverFile(e.target.files[0], 'edit-news-alert', document.getElementById('edit-news-photo-preview'));
      if (!prepared) { e.target.value = ''; return; }
      editNewsPhotoFile = prepared;
    }
  });

  overrideCheckbox.addEventListener('change', function () {
    gallerySection.style.display = overrideCheckbox.checked ? 'block' : 'none';
    if (!overrideCheckbox.checked) {
      editNewsGalleryFiles = [];
      galleryInput.value = '';
      renderEditNewsGalleryPicker();
    }
  });

  galleryInput.addEventListener('change', async function (e) {
    const files = Array.from(e.target.files);
    const maxSize = (f) => f.type.startsWith('video/') ? 100 * 1024 * 1024 : 15 * 1024 * 1024;
    const oversized = files.filter(f => f.size > maxSize(f));
    const validFiles = files.filter(f => f.size <= maxSize(f));
    if (oversized.length) {
      showAlert('edit-news-alert', oversized.length + ' file(s) are over the size limit (15MB for photos, 100MB for videos) and were not added: ' + oversized.map(f => f.name).join(', '), 'error');
    }
    const compressedFiles = await compressImageFiles(validFiles);
    editNewsGalleryFiles = editNewsGalleryFiles.concat(compressedFiles);
    renderEditNewsGalleryPicker();
    galleryInput.value = '';
  });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!editNewsCurrentItem) return;

    const title = document.getElementById('edit-news-title').value.trim();
    const news_type = document.getElementById('edit-news-type').value;
    const event_date = document.getElementById('edit-news-date').value;
    const summary = document.getElementById('edit-news-summary').value.trim();
    const body = document.getElementById('edit-news-body').value.trim();
    const overrideAlbum = overrideCheckbox.checked;

    if (!title || !news_type || !event_date || !body) {
      showAlert('edit-news-alert', 'Please fill in title, type, date, and content.', 'error');
      return;
    }
    if (overrideAlbum && editNewsGalleryFiles.length === 0) {
      showAlert('edit-news-alert', 'Please select the photos/videos to upload for the album, or uncheck "Replace the existing album\'s items" to keep it unchanged.', 'error');
      return;
    }

    try {
      const { html: processedBody, files: contentImageFiles } = await extractContentImages(body);

      const formData = new FormData();
      formData.append('title', title);
      formData.append('news_type', news_type);
      formData.append('event_date', event_date);
      formData.append('summary', summary);
      formData.append('body', processedBody);
      formData.append('override_album', overrideAlbum ? 'true' : 'false');
      if (editNewsPhotoFile) formData.append('photo', editNewsPhotoFile);
      if (overrideAlbum) editNewsGalleryFiles.forEach(file => formData.append('photos', file));
      contentImageFiles.forEach(file => formData.append('content_images', file));

      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/news/' + editNewsCurrentItem.id, {
        method: 'PUT',
        headers: { 'Authorization': 'Bearer ' + getToken() },
        body: formData,
      });
      if (!res.ok) {
        let message = 'Could not update the news item.';
        try {
          const data = await res.json();
          if (data && data.error) message = data.error;
        } catch (parseErr) {
          // Response wasn't JSON -- fall back to the generic message above.
        }
        showAlert('edit-news-alert', message, 'error');
        return;
      }
      showAlert('edit-news-alert', 'News item updated.', 'success');
      loadAdminNewsTable();
    } catch (err) {
      console.error(err);
      showAlert('edit-news-alert', 'Could not reach the server. Please check that the backend is running (npm start in the slna-backend folder) and try again.', 'error');
    }
  });
}

let albumTableCache = [];

function formatAlbumDate(value) {
  if (!value) return '-';
  const date = new Date(String(value).slice(0, 10) + 'T00:00:00');
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('en-GB');
}

async function loadAdminAlbumTable() {
  const tbody = document.getElementById('album-table-body');
  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/albums');
    if (!res.ok) throw new Error('bad status');
    const albums = await res.json();
    albumTableCache = albums;
    if (albums.length === 0) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#888;">No albums yet.</td></tr>'; return; }
    const apiOrigin = SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');
    tbody.innerHTML = albums.map(album => {
      const thumb = !album.cover_photo ? '-'
        : album.cover_media_type === 'video'
          ? '<video src="' + apiOrigin + album.cover_photo + '" class="thumb-preview" style="width:40px;height:40px;" muted preload="metadata"></video>'
          : '<img src="' + apiOrigin + album.cover_photo + '" class="thumb-preview" style="width:40px;height:40px;">';
      return '<tr><td>' + thumb + '</td><td>' + escapeHtml(album.title) + '</td><td>' + formatAlbumDate(album.event_date) + '</td><td>' + album.photo_count + ' item(s)</td><td><button class="btn btn-outline btn-sm" onclick="openAlbumPhotos(' + album.id + ')">Photos</button> <button class="btn btn-outline btn-sm" onclick="handleEditAlbumTitle(' + album.id + ')">Edit Title</button> <button class="btn btn-danger btn-sm" onclick="handleDeleteAlbum(' + album.id + ')">Delete</button></td></tr>';
    }).join('');
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#c0392b;">Could not load albums. Is the backend server running?</td></tr>';
  }
}

let albumTitleEditId = null;

function handleEditAlbumTitle(id) {
  const album = albumTableCache.find(function (candidate) { return Number(candidate.id) === Number(id); });
  if (!album) return;

  albumTitleEditId = id;
  document.getElementById('album-title-edit-alert').innerHTML = '';
  document.getElementById('album-title-edit-input').value = album.title || '';

  const modal = document.getElementById('album-title-edit-modal');
  modal.hidden = false;
  document.getElementById('album-title-edit-input').focus();
}

function closeAlbumTitleEditModal() {
  document.getElementById('album-title-edit-modal').hidden = true;
  albumTitleEditId = null;
}

function initAlbumTitleEditModal() {
  const modal = document.getElementById('album-title-edit-modal');
  if (!modal) return;

  const form = document.getElementById('album-title-edit-form');
  const cancelButton = document.getElementById('cancel-album-title-edit');
  const backdrop = modal.querySelector('.admin-confirm-backdrop');

  cancelButton.addEventListener('click', closeAlbumTitleEditModal);
  backdrop.addEventListener('click', closeAlbumTitleEditModal);

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !modal.hidden) closeAlbumTitleEditModal();
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!albumTitleEditId) return;

    const title = document.getElementById('album-title-edit-input').value.trim();
    if (!title) {
      showAlert('album-title-edit-alert', 'Please enter a title.', 'error');
      return;
    }

    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    submitButton.textContent = 'Saving...';

    try {
      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/albums/' + albumTitleEditId, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + getToken()
        },
        body: JSON.stringify({ title: title })
      });

      if (!res.ok) {
        let message = 'Could not update the album title.';
        try {
          const data = await res.json();
          if (data && data.error) message = data.error;
        } catch (parseErr) {
          // Response wasn't JSON -- fall back to the generic message above.
        }
        showAlert('album-title-edit-alert', message, 'error');
        return;
      }

      closeAlbumTitleEditModal();
      showAlert('album-table-alert', 'Album title updated.', 'success');
      loadAdminAlbumTable();
    } catch (err) {
      console.error(err);
      showAlert('album-title-edit-alert', 'Could not reach the server. Please check that the backend is running (npm start in the slna-backend folder) and try again.', 'error');
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Save Title';
    }
  });
}

async function handleDeleteAlbum(id) {
  const confirmed = await showSimpleConfirm({
    title: 'Delete Album',
    message: 'Are you sure you want to delete this album? This action cannot be undone.',
    confirmText: 'Delete Album'
  });
  if (!confirmed) return;
  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/albums/' + id, {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + getToken() },
    });
    if (!res.ok) {
      showAlert('album-table-alert', 'Could not delete this album. It may have already been removed.', 'error');
      return;
    }
    if (Number(albumPhotosAlbumId) === Number(id)) closeAlbumPhotos();
    showAlert('album-table-alert', 'Album deleted.', 'success');
    loadAdminAlbumTable();
  } catch (err) {
    console.error(err);
    showAlert('album-table-alert', 'Could not reach the server. Please check that the backend is running (npm start in the slna-backend folder) and try again.', 'error');
  }
}

// ---- Album photos: add more items to an album, or delete single ones ----

let albumPhotosAlbumId = null;
let albumPhotosNewFiles = [];

function albumPhotosApiOrigin() {
  return SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');
}

async function openAlbumPhotos(id) {
  const card = document.getElementById('album-photos-card');
  if (!card) return;

  albumPhotosAlbumId = id;
  albumPhotosNewFiles = [];
  document.getElementById('album-photos-add-input').value = '';
  updateAlbumPhotosUploadState();
  document.getElementById('album-photos-alert').innerHTML = '';
  card.hidden = false;

  await renderAlbumPhotos();
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeAlbumPhotos() {
  document.getElementById('album-photos-card').hidden = true;
  albumPhotosAlbumId = null;
  albumPhotosNewFiles = [];
}

async function renderAlbumPhotos() {
  const grid = document.getElementById('album-photos-grid');
  const titleEl = document.getElementById('album-photos-title');
  if (!albumPhotosAlbumId) return;

  grid.innerHTML = '<p class="admin-muted">Loading...</p>';

  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/albums/' + albumPhotosAlbumId);
    if (!res.ok) throw new Error('bad status');
    const album = await res.json();
    const photos = album.photos || [];

    titleEl.textContent = 'Photos & Videos in: ' + album.title;

    if (!photos.length) {
      grid.innerHTML = '<p class="admin-muted">No photos or videos yet. Upload some above.</p>';
      return;
    }

    const origin = albumPhotosApiOrigin();
    grid.innerHTML = photos.map(function (photo, index) {
      const isVideo = (photo.media_type || 'image') === 'video';
      const media = isVideo
          ? '<video src="' + origin + photo.photo_url + '" muted preload="metadata"></video><span class="media-play-icon">&#9658;</span>'
          : '<img src="' + origin + photo.photo_url + '" alt="" loading="lazy">';
      return '<div class="admin-album-photo">' +
          '<div class="admin-album-photo-media">' + media + (index === 0 ? '<span class="admin-album-cover-tag">Cover</span>' : '') + '</div>' +
          '<button type="button" class="btn btn-danger btn-sm" data-delete-album-photo="' + photo.id + '" data-kind="' + (isVideo ? 'video' : 'photo') + '">Delete</button>' +
          '</div>';
    }).join('');
  } catch (err) {
    console.error(err);
    grid.innerHTML = '<p class="admin-muted">Could not load this album. Please try again.</p>';
  }
}

function updateAlbumPhotosUploadState() {
  const count = albumPhotosNewFiles.length;
  const videos = albumPhotosNewFiles.filter(function (f) { return f.type.startsWith('video/'); }).length;
  const photos = count - videos;
  const parts = [];
  if (photos) parts.push(photos + ' photo' + (photos === 1 ? '' : 's'));
  if (videos) parts.push(videos + ' video' + (videos === 1 ? '' : 's'));

  document.getElementById('album-photos-add-count').textContent = count ? parts.join(' and ') + ' chosen' : 'No files chosen';
  const button = document.getElementById('album-photos-upload');
  button.disabled = !count;
  button.textContent = count ? 'Upload ' + parts.join(' and ') : 'Upload';
}

function initAlbumPhotosManager() {
  const card = document.getElementById('album-photos-card');
  if (!card) return;

  const input = document.getElementById('album-photos-add-input');
  const uploadButton = document.getElementById('album-photos-upload');

  document.getElementById('close-album-photos').addEventListener('click', closeAlbumPhotos);

  input.addEventListener('change', async function (e) {
    const files = Array.from(e.target.files);
    const maxSize = function (f) { return f.type.startsWith('video/') ? 100 * 1024 * 1024 : 15 * 1024 * 1024; };
    const oversized = files.filter(function (f) { return f.size > maxSize(f); });

    if (oversized.length) {
      showAlert('album-photos-alert', oversized.length + ' file(s) are over the size limit (15MB for photos, 100MB for videos) and were not added: ' +
          oversized.map(function (f) { return f.name; }).join(', '), 'error');
    }

    albumPhotosNewFiles = await compressImageFiles(files.filter(function (f) { return f.size <= maxSize(f); }));
    updateAlbumPhotosUploadState();
  });

  uploadButton.addEventListener('click', async function () {
    if (!albumPhotosAlbumId || !albumPhotosNewFiles.length) return;

    const what = document.getElementById('album-photos-add-count').textContent.replace(/ chosen$/, '');
    const confirmed = await showSimpleConfirm({
      title: 'Upload ' + what + '?',
      message: 'They will be added to this album and appear in the gallery straight away.',
      confirmText: 'Upload',
      danger: false
    });
    if (!confirmed) return;

    const formData = new FormData();
    albumPhotosNewFiles.forEach(function (file) { formData.append('photos', file); });

    uploadButton.disabled = true;
    uploadButton.textContent = 'Uploading...';

    try {
      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/albums/' + albumPhotosAlbumId + '/photos', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + getToken() },
        body: formData
      });
      const data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || 'Could not upload to this album.');

      albumPhotosNewFiles = [];
      input.value = '';
      updateAlbumPhotosUploadState();
      showAlert('album-photos-alert', what.charAt(0).toUpperCase() + what.slice(1) + ' added.', 'success');
      renderAlbumPhotos();
      loadAdminAlbumTable();
    } catch (err) {
      console.error(err);
      showAlert('album-photos-alert', err.message || 'Could not upload to this album.', 'error');
      updateAlbumPhotosUploadState();
    }
  });

  document.getElementById('album-photos-grid').addEventListener('click', async function (e) {
    const button = e.target.closest('[data-delete-album-photo]');
    if (!button) return;

    const kind = button.getAttribute('data-kind');
    const confirmed = await showSimpleConfirm({
      title: 'Delete ' + kind + '?',
      message: 'This ' + kind + ' will be removed from the album and the gallery. This cannot be undone.',
      confirmText: 'Delete ' + kind.charAt(0).toUpperCase() + kind.slice(1)
    });
    if (!confirmed) return;

    button.disabled = true;

    try {
      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/albums/photos/' + button.getAttribute('data-delete-album-photo'), {
        method: 'DELETE',
        headers: { 'Authorization': 'Bearer ' + getToken() }
      });
      const data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || 'Could not delete this ' + kind + '.');

      showAlert('album-photos-alert', kind.charAt(0).toUpperCase() + kind.slice(1) + ' deleted.', 'success');
      renderAlbumPhotos();
      loadAdminAlbumTable();
    } catch (err) {
      console.error(err);
      button.disabled = false;
      showAlert('album-photos-alert', err.message || 'Could not delete this ' + kind + '.', 'error');
    }
  });
}

// ---- User Queries (Contact SLNA form submissions) ----

let activeQueryStatus = 'new';
let contactQueriesCache = [];

const CONTACT_QUERY_SUBJECT_LABELS = {
  general: 'General Inquiry',
  feedback: 'Feedback / Suggestion',
  membership: 'Membership Query',
  events: 'Events & CPD',
  other: 'Other'
};

function escapeHtml(value) {
  return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
}

function formatQueryDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

function updateContactQueriesBadge() {
  const badge = document.getElementById('queries-new-count');
  if (!badge) return;
  const newCount = contactQueriesCache.filter(q => q.status === 'new').length;
  badge.textContent = String(newCount);
}

function renderContactQueriesTable() {
  const tbody = document.getElementById('contact-queries-table-body');
  if (!tbody) return;

  const filtered = activeQueryStatus === 'all'
      ? contactQueriesCache
      : contactQueriesCache.filter(q => q.status === activeQueryStatus);

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-table-state">No queries found.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(function (item) {
    const isNew = item.status === 'new';
    const toggleLabel = isNew ? 'Mark as Read' : 'Mark as New';
    const toggleStatus = isNew ? 'read' : 'new';
    const statusBadgeClass = isNew ? 'badge-typed' : 'badge-file';
    const statusLabel = isNew ? 'New' : 'Read';
    const subjectLabel = CONTACT_QUERY_SUBJECT_LABELS[item.subject] || item.subject;

    const isReplied = Boolean(item.replied_at);
    const replyBadgeClass = isReplied ? 'badge-typed' : 'badge-file';
    const replyLabel = isReplied ? 'Replied' : 'Not Replied';
    const replyButtonLabel = isReplied ? 'Reply Again' : 'Reply';

    return '<tr>' +
        '<td>' + escapeHtml(item.full_name) + '</td>' +
        '<td>' + escapeHtml(item.email) + '<br><span class="admin-muted">' + escapeHtml(item.mobile_number) + '</span></td>' +
        '<td>' + escapeHtml(subjectLabel) + '</td>' +
        '<td style="white-space:pre-wrap;">' + escapeHtml(item.message) + '</td>' +
        '<td>' + escapeHtml(formatQueryDate(item.created_at)) + '</td>' +
        '<td>' +
        '<div class="status-badge-stack">' +
        '<span class="badge-source ' + statusBadgeClass + '">' + statusLabel + '</span>' +
        '<span class="badge-source ' + replyBadgeClass + '">' + replyLabel + '</span>' +
        '</div>' +
        (isReplied ? '<span class="admin-muted" style="display:block; margin-top:4px;">' + escapeHtml(formatQueryDate(item.replied_at)) + '</span>' : '') +
        '</td>' +
        '<td>' +
        '<div class="row-actions">' +
        '<button class="btn btn-outline btn-sm" onclick="openQueryReplyModal(\'' + item.id + '\')">' + replyButtonLabel + '</button>' +
        '<button class="btn btn-outline btn-sm" onclick="handleToggleQueryStatus(\'' + item.id + '\', \'' + toggleStatus + '\')">' + toggleLabel + '</button>' +
        '<button class="btn btn-danger btn-sm" onclick="handleDeleteQuery(\'' + item.id + '\')">Delete</button>' +
        '</div>' +
        '</td>' +
        '</tr>';
  }).join('');
}

async function loadContactQueries() {
  const tbody = document.getElementById('contact-queries-table-body');
  if (!tbody) return;

  tbody.innerHTML = '<tr><td colspan="7" class="empty-table-state">Loading queries...</td></tr>';

  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/contact-queries', {
      headers: { 'Authorization': 'Bearer ' + getToken() }
    });
    if (!res.ok) throw new Error('bad status');
    contactQueriesCache = await res.json();
    updateContactQueriesBadge();
    renderContactQueriesTable();
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-table-state" style="color:#c0392b;">Could not load queries. Is the backend server running?</td></tr>';
  }
}

async function handleToggleQueryStatus(id, newStatus) {
  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/contact-queries/' + id + '/status', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + getToken()
      },
      body: JSON.stringify({ status: newStatus })
    });
    if (!res.ok) {
      showAlert('contact-queries-alert', 'Could not update this query.', 'error');
      return;
    }
    await loadContactQueries();
  } catch (err) {
    console.error(err);
    showAlert('contact-queries-alert', 'Could not reach the server. Please check that the backend is running (npm start in the slna-backend folder) and try again.', 'error');
  }
}

async function handleDeleteQuery(id) {
  const confirmed = await showSimpleConfirm({
    title: 'Delete Query',
    message: 'Are you sure you want to delete this query? This action cannot be undone.',
    confirmText: 'Delete Query'
  });
  if (!confirmed) return;
  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/contact-queries/' + id, {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + getToken() }
    });
    if (!res.ok) {
      showAlert('contact-queries-alert', 'Could not delete this query. It may have already been removed.', 'error');
      return;
    }
    showAlert('contact-queries-alert', 'Query deleted.', 'success');
    loadContactQueries();
  } catch (err) {
    console.error(err);
    showAlert('contact-queries-alert', 'Could not reach the server. Please check that the backend is running (npm start in the slna-backend folder) and try again.', 'error');
  }
}

let activeReplyQueryId = null;

function openQueryReplyModal(id) {
  const modal = document.getElementById('contact-query-reply-modal');
  // contact_queries.id is a Postgres bigint, which node-pg returns as a
  // string (to avoid precision loss) -- compare as strings so this still
  // matches regardless of whether the caller passed a string or number.
  const query = contactQueriesCache.find(function (q) { return String(q.id) === String(id); });
  if (!modal || !query) return;

  activeReplyQueryId = id;

  document.getElementById('contact-query-reply-original').textContent = query.message;

  const previousReplyEl = document.getElementById('contact-query-reply-previous');
  if (query.replied_at) {
    previousReplyEl.textContent =
        'Previously replied on ' + formatQueryDate(query.replied_at) + ':\n' + query.admin_reply;
    previousReplyEl.style.display = '';
  } else {
    previousReplyEl.textContent = '';
    previousReplyEl.style.display = 'none';
  }

  const replyInput = document.getElementById('contact-query-reply-text');
  const replyError = document.getElementById('contact-query-reply-error');
  replyInput.value = '';
  replyError.textContent = '';
  replyError.classList.remove('is-visible');
  replyInput.classList.remove('input-error');

  modal.hidden = false;
  replyInput.focus();
}

function closeQueryReplyModal() {
  const modal = document.getElementById('contact-query-reply-modal');
  if (modal) modal.hidden = true;
  activeReplyQueryId = null;
}

async function handleSendQueryReply() {
  const replyInput = document.getElementById('contact-query-reply-text');
  const replyError = document.getElementById('contact-query-reply-error');
  const sendButton = document.getElementById('confirm-contact-query-reply');

  const reply = replyInput.value.trim();

  if (!reply) {
    replyError.textContent = 'A reply message is required.';
    replyError.classList.add('is-visible');
    replyInput.classList.add('input-error');
    replyInput.focus();
    return;
  }

  if (!activeReplyQueryId) return;

  sendButton.disabled = true;

  try {
    const res = await fetch(
        SLNA_CONFIG.API_BASE_URL + '/contact-queries/' + activeReplyQueryId + '/reply',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + getToken()
          },
          body: JSON.stringify({ reply: reply })
        }
    );

    const data = await res.json().catch(function () { return null; });

    if (!res.ok) {
      replyError.textContent = (data && data.error) || 'Could not send the reply. Please try again.';
      replyError.classList.add('is-visible');
      return;
    }

    closeQueryReplyModal();
    showAlert('contact-queries-alert', 'Reply sent.', 'success');
    await loadContactQueries();
  } catch (err) {
    console.error(err);
    replyError.textContent = 'Could not reach the server. Please check that the backend is running and try again.';
    replyError.classList.add('is-visible');
  } finally {
    sendButton.disabled = false;
  }
}

function initContactQueryReplyModal() {
  const modal = document.getElementById('contact-query-reply-modal');
  if (!modal) return;

  const cancelButton = document.getElementById('cancel-contact-query-reply');
  const confirmButton = document.getElementById('confirm-contact-query-reply');
  const backdrop = modal.querySelector('.admin-confirm-backdrop');
  const replyInput = document.getElementById('contact-query-reply-text');

  if (cancelButton) cancelButton.addEventListener('click', closeQueryReplyModal);
  if (backdrop) backdrop.addEventListener('click', closeQueryReplyModal);
  if (confirmButton) confirmButton.addEventListener('click', handleSendQueryReply);

  if (replyInput) {
    replyInput.addEventListener('input', function () {
      const replyError = document.getElementById('contact-query-reply-error');
      replyError.textContent = '';
      replyError.classList.remove('is-visible');
      replyInput.classList.remove('input-error');
    });
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !modal.hidden) closeQueryReplyModal();
  });
}

function initContactQueries() {
  document.querySelectorAll('[data-query-status]').forEach(function (button) {
    button.addEventListener('click', function () {
      activeQueryStatus = button.getAttribute('data-query-status');

      document.querySelectorAll('[data-query-status]').forEach(function (tab) {
        tab.classList.remove('active');
      });

      button.classList.add('active');
      renderContactQueriesTable();
    });
  });

  const refreshButton = document.getElementById('refresh-contact-queries');
  if (refreshButton) {
    refreshButton.addEventListener('click', loadContactQueries);
  }

  initContactQueryReplyModal();

  loadContactQueries();
}

function renderMembershipFeeField(fee) {
  const amountValue = fee.amount === null ? '' : fee.amount;

  return `
    <div class="form-group membership-fee-field" data-fee-key="${escapeHtml(fee.key)}">
      <label>${escapeHtml(fee.label)}</label>
      <div style="display:flex; align-items:center; gap:14px; flex-wrap:wrap;">
        <input
          type="number"
          min="0"
          step="0.01"
          class="fee-amount-input"
          value="${escapeHtml(amountValue)}"
          ${fee.is_tba ? 'disabled' : ''}
          style="max-width:160px;"
        >
        <label style="font-weight:400; display:flex; align-items:center; gap:6px;">
          <input type="checkbox" class="fee-tba-checkbox" style="width:auto; padding:0;" ${fee.is_tba ? 'checked' : ''}>
          To be announced
        </label>
      </div>
    </div>
  `;
}

function isValidFeeAmount(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return false;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed >= 0;
}

async function loadMembershipFees() {
  const container = document.getElementById('membership-fees-fields');
  if (!container) return;

  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/membership-fees');
    if (!res.ok) throw new Error('bad status');
    // The old separate "upgrade" fee is retired: an upgrade now costs the
    // new category's fee (less any loyalty discount, set below).
    const fees = (await res.json())
      .filter(function (fee) { return fee.key !== 'upgrade'; })
      .map(function (fee) {
        return Object.assign({}, fee, {
          label: fee.label + (fee.is_annual ? ' — per year' : ' — one-time')
        });
      });

    if (!fees.length) {
      container.innerHTML = '<div class="empty-table-state">No fees configured.</div>';
      return;
    }

    container.innerHTML = fees.map(renderMembershipFeeField).join('');

    container.querySelectorAll('.membership-fee-field').forEach(function (field) {
      const checkbox = field.querySelector('.fee-tba-checkbox');
      const amountInput = field.querySelector('.fee-amount-input');

      checkbox.addEventListener('change', function () {
        amountInput.disabled = checkbox.checked;
        if (!checkbox.checked) amountInput.focus();
      });
    });
  } catch (err) {
    container.innerHTML = '<div class="empty-table-state">Could not load fees. Is the backend server running?</div>';
  }
}

function initMembershipFees() {
  const form = document.getElementById('membership-fees-form');
  if (!form) return;

  form.addEventListener('submit', async function (e) {
    e.preventDefault();

    const fields = Array.from(document.querySelectorAll('.membership-fee-field'));
    const updates = [];

    for (const field of fields) {
      const key = field.dataset.feeKey;
      const isTba = field.querySelector('.fee-tba-checkbox').checked;
      const amountValue = field.querySelector('.fee-amount-input').value;

      if (!isTba && !isValidFeeAmount(amountValue)) {
        showAlert('membership-fees-alert', field.querySelector('label').textContent + ': enter a valid amount of 0 or more, or tick "To be announced".', 'error');
        return;
      }

      updates.push({ key: key, amount: isTba ? 0 : Number(amountValue), is_tba: isTba });
    }

    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;

    try {
      const results = await Promise.all(updates.map(function (update) {
        return fetch(SLNA_CONFIG.API_BASE_URL + '/membership-fees/' + encodeURIComponent(update.key), {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + getToken()
          },
          body: JSON.stringify({ amount: update.amount, is_tba: update.is_tba })
        });
      }));

      if (results.some(function (res) { return !res.ok; })) {
        throw new Error('One or more fees could not be saved.');
      }

      showAlert('membership-fees-alert', 'Membership fees updated.', 'success');
      await loadMembershipFees();
    } catch (err) {
      showAlert('membership-fees-alert', 'Could not save fees. Is the backend server running?', 'error');
    } finally {
      submitButton.disabled = false;
    }
  });

  loadMembershipFees();
}

// --- Member Directory (Member Directory tab) ---
// Everyone who is currently or was a lifetime member, from two sources:
//   - legacy_lifetime_members (the pre-digital roll -- "Legacy Members")
//   - membership_applications with application_status = 'approved'
//     ("Newly Accepted")
// Both sources now carry an is_active flag (see db/migrate-member-
// deactivation.js). Newly Accepted/Legacy Members are read/search/edit
// (personal details only, never the membership number) and show active
// members only; deactivating moves a member out of those and into
// Deactivated Members instead -- a soft flag, never a delete (see the
// backend's PATCH .../deactivate routes). "Deactivated Members" and "All
// Active Members" are both read-only combined views (legacy first, then
// new -- matching the Excel export order), with a Review action instead
// of Edit/Deactivate.

async function memberDirectoryParseApiError(res) {
  try {
    const data = await res.json();
    if (data && data.error) return data.error;
    if (data && data.message) return data.message;
  } catch (e) {
    // response wasn't JSON -- fall through to generic message
  }
  return 'Something went wrong (status ' + res.status + '). Please try again.';
}

const MEMBER_EDIT_FIELD_MAP = [
  ['fullName', 'member-edit-full-name'],
  ['nameWithInitials', 'member-edit-name-with-initials'],
  ['title', 'member-edit-title'],
  ['nicNumber', 'member-edit-nic'],
  ['dateOfBirth', 'member-edit-dob'],
  ['sex', 'member-edit-sex'],
  ['maritalStatus', 'member-edit-marital-status'],
  ['permanentAddress', 'member-edit-permanent-address'],
  ['currentWorkingPlace', 'member-edit-working-place'],
  ['officialAddress', 'member-edit-official-address'],
  ['mobileNumber', 'member-edit-mobile'],
  ['whatsappNumber', 'member-edit-whatsapp'],
  ['residentialNumber', 'member-edit-residential'],
  ['officeNumber', 'member-edit-office-number'],
  ['emailAddress', 'member-edit-email'],
  ['slncRegistrationNumber', 'member-edit-slnc-number'],
  ['slncRegistrationDate', 'member-edit-slnc-date'],
  ['designation', 'member-edit-designation'],
  ['firstAppointmentDate', 'member-edit-first-appointment-date'],
  ['firstAppointmentPlace', 'member-edit-first-appointment-place'],
  ['nursingSchool', 'member-edit-nursing-school'],
  ['batch', 'member-edit-batch'],
  ['higherEducationalQualification', 'member-edit-higher-qualification']
];

function initMemberDirectoryAdmin() {
  const newTbody = document.getElementById('new-members-table-body');
  const legacyTbody = document.getElementById('legacy-members-table-body');
  const deactivatedTbody = document.getElementById('deactivated-members-table-body');
  const allTbody = document.getElementById('all-members-table-body');
  if (!newTbody || !legacyTbody || !deactivatedTbody || !allTbody) return;

  const newSearchInput = document.getElementById('new-members-search');
  const legacySearchInput = document.getElementById('legacy-members-search');
  const deactivatedSearchInput = document.getElementById('deactivated-members-search');
  const allSearchInput = document.getElementById('all-members-search');
  const refreshButton = document.getElementById('refresh-member-directory');
  const downloadButton = document.getElementById('download-member-directory');
  const addLegacyMemberButton = document.getElementById('add-legacy-member');
  const addNewMemberButton = document.getElementById('add-new-member');

  const modal = document.getElementById('member-edit-modal');
  const form = document.getElementById('member-edit-form');
  const closeButton = document.getElementById('member-edit-close');
  const cancelButton = document.getElementById('member-edit-cancel');
  const backdrop = modal ? modal.querySelector('.admin-confirm-backdrop') : null;
  const membershipNumberDisplay = document.getElementById('member-edit-membership-number');
  const fetchNextMemberMembershipNumberButton = document.getElementById('member-edit-fetch-next-membership-number');

  let legacyMembers = [];
  let newMembers = [];
  let activeEdit = null; // { source: 'legacy'|'new'|'legacy-create', id, referenceNumber, fullName }

  // Per-tab sort state for the "Membership #" / "Name" sortable column
  // headers -- { key: 'membershipNumber'|'fullName'|null, dir: 1|-1 }.
  // Every tab starts sorted by membership number, highest first.
  const newSortState = { key: 'membershipNumber', dir: -1 };
  const legacySortState = { key: 'membershipNumber', dir: -1 };
  const deactivatedSortState = { key: 'membershipNumber', dir: -1 };
  const allSortState = { key: 'membershipNumber', dir: -1 };

  // Membership numbers come in several formats ("2085", "LT 2199",
  // "W 266", "K 293/1994"): compare by the number in them first, so a
  // letter prefix doesn't push a number out of order.
  function membershipNumberValue(value) {
    const match = /\d+/.exec(value);
    return match ? Number(match[0]) : -1;
  }

  function sortByKey(list, sortState, getMember) {
    if (!sortState.key) return list;

    return list.slice().sort(function (a, b) {
      const av = String((getMember(a) || {})[sortState.key] || '').trim();
      const bv = String((getMember(b) || {})[sortState.key] || '').trim();

      if (sortState.key === 'membershipNumber') {
        const diff = membershipNumberValue(av) - membershipNumberValue(bv);
        if (diff !== 0) return diff * sortState.dir;
      }

      return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * sortState.dir;
    });
  }

  function setupSortableHeaders(tableEl, sortState, onChange) {
    if (!tableEl) return;

    const headers = tableEl.querySelectorAll('th.sortable-th[data-sort-key]');

    function updateIndicators() {
      headers.forEach(function (th) {
        const arrow = th.querySelector('.sort-arrow');
        if (!arrow) return;
        if (th.dataset.sortKey === sortState.key) {
          arrow.textContent = sortState.dir === 1 ? '▲' : '▼';
          arrow.classList.add('sort-arrow-active');
        } else {
          // Neutral up/down icon shown at all times on every sortable
          // header, not just on hover -- otherwise there's no visual cue
          // that the column is sortable at all.
          arrow.textContent = '⇕';
          arrow.classList.remove('sort-arrow-active');
        }
      });
    }

    updateIndicators();

    headers.forEach(function (th) {
      th.addEventListener('click', function () {
        const key = th.dataset.sortKey;
        if (sortState.key === key) {
          sortState.dir = sortState.dir * -1;
        } else {
          sortState.key = key;
          // Membership numbers read best highest first; text columns A-Z.
          sortState.dir = key === 'membershipNumber' ? -1 : 1;
        }
        updateIndicators();
        onChange();
      });
    });
  }

  async function loadMemberDirectory() {
    newTbody.innerHTML = '<tr><td colspan="6" class="empty-table-state">Loading&hellip;</td></tr>';
    legacyTbody.innerHTML = '<tr><td colspan="6" class="empty-table-state">Loading&hellip;</td></tr>';
    deactivatedTbody.innerHTML = '<tr><td colspan="7" class="empty-table-state">Loading&hellip;</td></tr>';
    allTbody.innerHTML = '<tr><td colspan="7" class="empty-table-state">Loading&hellip;</td></tr>';

    try {
      const [legacyRes, applicationsRes] = await Promise.all([
        fetch(SLNA_CONFIG.API_BASE_URL + '/legacy-members', {
          headers: { Authorization: 'Bearer ' + getToken() }
        }),
        fetch(SLNA_CONFIG.API_BASE_URL + '/membership/admin/applications', {
          headers: { Authorization: 'Bearer ' + getToken() }
        })
      ]);

      if (!legacyRes.ok) throw new Error(await memberDirectoryParseApiError(legacyRes));
      if (!applicationsRes.ok) throw new Error(await memberDirectoryParseApiError(applicationsRes));

      const legacyData = await legacyRes.json();
      const applicationsData = await applicationsRes.json();

      legacyMembers = legacyData.members || [];
      newMembers = (applicationsData.applications || []).filter(
          function (app) { return app.applicationStatus === 'approved'; }
      );

      renderNewMembers();
      renderLegacyMembers();
      renderDeactivatedMembers();
      renderAllMembers();
      updateTotalMemberCount();
    } catch (error) {
      const errorRow = function (colspan) {
        return '<tr><td colspan="' + colspan + '" class="empty-table-state">Could not load members. Is the backend server running?</td></tr>';
      };
      newTbody.innerHTML = errorRow(6);
      legacyTbody.innerHTML = errorRow(6);
      deactivatedTbody.innerHTML = errorRow(7);
      allTbody.innerHTML = errorRow(7);
      console.error(error);
    }
  }

  function isActiveMember(member) {
    return member.isActive !== false;
  }

  // The tab badge and the heading badge are both the ACTIVE count --
  // that's the number that actually matters day to day.
  function updateTotalMemberCount() {
    const activeTotal = legacyMembers.filter(isActiveMember).length +
        newMembers.filter(isActiveMember).length;

    const tabBadge = document.getElementById('member-directory-total-count');
    if (tabBadge) tabBadge.textContent = String(activeTotal);

    const activeCountEl = document.getElementById('member-directory-panel-active-count');
    if (activeCountEl) activeCountEl.textContent = activeTotal + ' Active';
  }

  function matchesSearch(record, searchTerm) {
    if (!searchTerm) return true;
    const searchable = [record.fullName, record.membershipNumber, record.nicNumber]
        .join(' ')
        .toLowerCase();
    return searchable.indexOf(searchTerm) !== -1;
  }

  function manualEntryBadge(member) {
    return member.isManualEntry
        ? ' <span class="badge-source badge-manual">Manually Added</span>'
        : '';
  }

  function editableRow(member, source) {
    const key = source === 'legacy' ? member.id : member.referenceNumber;
    return '<tr>' +
        '<td>' + escapeHtml(member.membershipNumber || '') + '</td>' +
        '<td>' + escapeHtml(member.fullName) + manualEntryBadge(member) + '</td>' +
        '<td>' + escapeHtml(member.currentWorkingPlace || '') + '</td>' +
        '<td>' + escapeHtml(member.nicNumber || '') + '</td>' +
        '<td>' + escapeHtml(member.mobileNumber || '') + '</td>' +
        '<td>' +
        '<button type="button" class="btn btn-outline btn-sm" data-edit-source="' + source +
        '" data-edit-key="' + escapeHtml(String(key)) + '">Edit</button>' +
        // Deactivate is inside the Edit popup, not on the table row.
        '</td>' +
        '</tr>';
  }

  // Shared row shape for the two combined (legacy + new) views --
  // Deactivated Members and All Active Members -- both read-only, both
  // with a Review action instead of Edit/Deactivate.
  function combinedViewRow(member, sourceLabel, sourceKey) {
    const key = sourceKey === 'legacy' ? member.id : member.referenceNumber;
    return '<tr>' +
        '<td>' + escapeHtml(member.membershipNumber || '') + '</td>' +
        '<td>' + escapeHtml(sourceLabel) + '</td>' +
        '<td>' + escapeHtml(member.fullName) + manualEntryBadge(member) + '</td>' +
        '<td>' + escapeHtml(member.currentWorkingPlace || '') + '</td>' +
        '<td>' + escapeHtml(member.nicNumber || '') + '</td>' +
        '<td>' + escapeHtml(member.mobileNumber || '') + '</td>' +
        '<td><button type="button" class="btn btn-outline btn-sm" data-view-source="' + sourceKey +
        '" data-view-key="' + escapeHtml(String(key)) + '">Review</button></td>' +
        '</tr>';
  }

  function renderNewMembers() {
    const searchTerm = (newSearchInput && newSearchInput.value || '').toLowerCase().trim();
    let filtered = newMembers
        .filter(isActiveMember)
        .filter(function (m) { return matchesSearch(m, searchTerm); });
    filtered = sortByKey(filtered, newSortState, function (m) { return m; });

    newTbody.innerHTML = filtered.length
        ? filtered.map(function (m) { return editableRow(m, 'new'); }).join('')
        : '<tr><td colspan="6" class="empty-table-state">No newly accepted members to display.</td></tr>';
  }

  function renderLegacyMembers() {
    const searchTerm = (legacySearchInput && legacySearchInput.value || '').toLowerCase().trim();
    let filtered = legacyMembers
        .filter(isActiveMember)
        .filter(function (m) { return matchesSearch(m, searchTerm); });
    filtered = sortByKey(filtered, legacySortState, function (m) { return m; });

    legacyTbody.innerHTML = filtered.length
        ? filtered.map(function (m) { return editableRow(m, 'legacy'); }).join('')
        : '<tr><td colspan="6" class="empty-table-state">No legacy members to display.</td></tr>';
  }

  // Legacy members first, then newly accepted -- same order as the Excel
  // export -- used by both combined (read-only) views below.
  function combinedEntries(predicate) {
    return legacyMembers
        .filter(predicate)
        .map(function (m) { return { member: m, source: 'Legacy', sourceKey: 'legacy' }; })
        .concat(
            newMembers
                .filter(predicate)
                .map(function (m) { return { member: m, source: 'New', sourceKey: 'new' }; })
        );
  }

  function renderDeactivatedMembers() {
    const searchTerm = (deactivatedSearchInput && deactivatedSearchInput.value || '').toLowerCase().trim();
    let combined = combinedEntries(function (m) { return !isActiveMember(m); })
        .filter(function (entry) { return matchesSearch(entry.member, searchTerm); });
    combined = sortByKey(combined, deactivatedSortState, function (entry) { return entry.member; });

    deactivatedTbody.innerHTML = combined.length
        ? combined.map(function (entry) {
          return combinedViewRow(entry.member, entry.source, entry.sourceKey);
        }).join('')
        : '<tr><td colspan="7" class="empty-table-state">No deactivated members to display.</td></tr>';
  }

  function renderAllMembers() {
    const searchTerm = (allSearchInput && allSearchInput.value || '').toLowerCase().trim();
    let combined = combinedEntries(isActiveMember)
        .filter(function (entry) { return matchesSearch(entry.member, searchTerm); });
    combined = sortByKey(combined, allSortState, function (entry) { return entry.member; });

    allTbody.innerHTML = combined.length
        ? combined.map(function (entry) {
          return combinedViewRow(entry.member, entry.source, entry.sourceKey);
        }).join('')
        : '<tr><td colspan="7" class="empty-table-state">No members to display.</td></tr>';
  }

  // Membership Number, Full Name, and Name with Initials behave
  // differently depending on whether the shared modal is adding a brand
  // new legacy member or editing an existing legacy/new member: only the
  // "create" case lets membershipNumber be typed in, and only it requires
  // nameWithInitials while making fullName optional (it falls back to
  // nameWithInitials server-side if left blank).
  // Matches the show/clear inline-error pattern already used for
  // #membership-number above (an .input-error class on the field plus a
  // sibling .membership-field-error paragraph toggled with .is-visible)
  // rather than relying on the browser's native required-field bubble.
  function showFieldError(inputId, errorId, message) {
    const input = document.getElementById(inputId);
    const errorEl = document.getElementById(errorId);

    if (input) {
      input.classList.add('input-error');
      input.setAttribute('aria-invalid', 'true');
    }

    if (errorEl) {
      errorEl.textContent = message;
      errorEl.classList.add('is-visible');
    }
  }

  function clearFieldError(inputId, errorId) {
    const input = document.getElementById(inputId);
    const errorEl = document.getElementById(errorId);

    if (input) {
      input.classList.remove('input-error');
      input.removeAttribute('aria-invalid');
    }

    if (errorEl) {
      errorEl.textContent = '';
      errorEl.classList.remove('is-visible');
    }
  }

  const CREATE_INFO_TEXT = {
    'legacy-create':
        'A legacy member can be added with just a Membership Number and Name with ' +
        'Initials if the rest of their details aren\'t available yet — those ' +
        'can be filled in later.',
    'new-create':
        'For a member accepted outside the online application (e.g. a paper/PDF ' +
        'join form submitted directly to SLNA). Only a Membership Number and Name ' +
        'with Initials are required here — the rest can be filled in later. ' +
        'This record will be marked “Manually Added” for audit.'
  };

  const CREATE_MODAL_TITLE = {
    'legacy-create': 'Add Legacy Member',
    'new-create': 'Add New Member'
  };

  function setEditModalMode(mode) {
    const isCreate = mode === 'legacy-create' || mode === 'new-create';
    const isView = mode === 'view';

    document.getElementById('member-edit-modal-title').textContent =
        isCreate ? CREATE_MODAL_TITLE[mode] : (isView ? 'View Member Details' : 'Update Member Details');

    const createInfo = document.getElementById('member-edit-create-info');
    if (createInfo) createInfo.style.display = isCreate ? '' : 'none';

    const createInfoText = document.getElementById('member-edit-create-info-text');
    if (createInfoText && isCreate) createInfoText.textContent = CREATE_INFO_TEXT[mode];

    // Read-only review for Deactivated Members / All Active Members --
    // every field disabled, no Save, "Close" instead of "Cancel".
    MEMBER_EDIT_FIELD_MAP.forEach(function (pair) {
      const input = document.getElementById(pair[1]);
      if (input) input.disabled = isView;
    });

    const submitButton = document.getElementById('member-edit-submit');
    if (submitButton) submitButton.style.display = isView ? 'none' : '';

    const deactivateButton = document.getElementById('member-edit-deactivate');
    if (deactivateButton) deactivateButton.hidden = mode !== 'edit';

    if (cancelButton) cancelButton.textContent = isView ? 'Close' : 'Cancel';

    if (membershipNumberDisplay) {
      membershipNumberDisplay.disabled = !isCreate;
      membershipNumberDisplay.required = isCreate;
    }

    // Legacy members use the old pre-digital numbering (several formats,
    // none of them "LT <n>"), so the suggested-next-number lookup --
    // which only follows the current "LT <n>" scheme -- is only offered
    // on the Add New Member form, not Add Legacy Member.
    if (fetchNextMemberMembershipNumberButton) {
      fetchNextMemberMembershipNumberButton.style.display =
          mode === 'new-create' ? '' : 'none';
    }

    const nameWithInitialsInput = document.getElementById('member-edit-name-with-initials');
    if (nameWithInitialsInput) nameWithInitialsInput.required = isCreate;

    const fullNameInput = document.getElementById('member-edit-full-name');
    if (fullNameInput) fullNameInput.required = !isCreate;

    const fullNameHelp = document.getElementById('member-edit-full-name-help');
    if (fullNameHelp) fullNameHelp.style.display = isCreate ? '' : 'none';

    const membershipNumberHelp = document.getElementById('member-edit-membership-number-help');
    if (membershipNumberHelp) membershipNumberHelp.style.display = isCreate ? 'none' : '';

    const nameWithInitialsAsterisk = document.getElementById('member-edit-name-with-initials-asterisk');
    if (nameWithInitialsAsterisk) nameWithInitialsAsterisk.style.display = isCreate ? '' : 'none';

    const membershipNumberAsterisk = document.getElementById('member-edit-membership-number-asterisk');
    if (membershipNumberAsterisk) membershipNumberAsterisk.style.display = isCreate ? '' : 'none';

    clearFieldError('member-edit-membership-number', 'member-edit-membership-number-error');
    clearFieldError('member-edit-name-with-initials', 'member-edit-name-with-initials-error');
  }

  if (fetchNextMemberMembershipNumberButton) {
    fetchNextMemberMembershipNumberButton.addEventListener(
        'click',
        async function () {
          clearFieldError('member-edit-membership-number', 'member-edit-membership-number-error');

          fetchNextMemberMembershipNumberButton.disabled = true;

          try {
            membershipNumberDisplay.value = await fetchNextMembershipNumber();
          } catch (error) {
            showFieldError(
                'member-edit-membership-number',
                'member-edit-membership-number-error',
                error.message || 'Could not fetch the next membership number.'
            );
          } finally {
            fetchNextMemberMembershipNumberButton.disabled = false;
          }
        }
    );
  }

  function openMemberEditModal(source, member) {
    if (!modal) return;

    activeEdit = { source: source, id: member.id, referenceNumber: member.referenceNumber, fullName: member.fullName };
    setEditModalMode('edit');

    if (membershipNumberDisplay) membershipNumberDisplay.value = member.membershipNumber || '';

    MEMBER_EDIT_FIELD_MAP.forEach(function (pair) {
      const input = document.getElementById(pair[1]);
      if (input) input.value = member[pair[0]] || '';
    });

    document.getElementById('member-edit-alert').innerHTML = '';
    modal.hidden = false;

    // The dialog itself scrolls (it's taller than the viewport with all
    // these fields) -- without this, a previous edit's scroll position
    // carries over into the next one, landing mid-form instead of at the
    // top.
    const dialog = modal.querySelector('.admin-edit-dialog');
    if (dialog) dialog.scrollTop = 0;
  }

  function openAddLegacyMemberModal() {
    if (!modal) return;

    activeEdit = { source: 'legacy-create' };
    setEditModalMode('legacy-create');

    if (membershipNumberDisplay) membershipNumberDisplay.value = '';

    MEMBER_EDIT_FIELD_MAP.forEach(function (pair) {
      const input = document.getElementById(pair[1]);
      if (input) input.value = '';
    });

    document.getElementById('member-edit-alert').innerHTML = '';
    modal.hidden = false;

    const dialog = modal.querySelector('.admin-edit-dialog');
    if (dialog) dialog.scrollTop = 0;
  }

  function openAddNewMemberModal() {
    if (!modal) return;

    activeEdit = { source: 'new-create' };
    setEditModalMode('new-create');

    if (membershipNumberDisplay) membershipNumberDisplay.value = '';

    MEMBER_EDIT_FIELD_MAP.forEach(function (pair) {
      const input = document.getElementById(pair[1]);
      if (input) input.value = '';
    });

    document.getElementById('member-edit-alert').innerHTML = '';
    modal.hidden = false;

    const dialog = modal.querySelector('.admin-edit-dialog');
    if (dialog) dialog.scrollTop = 0;
  }

  // Read-only review used by Deactivated Members and All Active Members --
  // same fields as the edit modal, but every field disabled and no Save
  // (see setEditModalMode's isView branch).
  function openViewMemberModal(source, member) {
    if (!modal) return;

    activeEdit = { source: 'view' };
    setEditModalMode('view');

    if (membershipNumberDisplay) membershipNumberDisplay.value = member.membershipNumber || '';

    MEMBER_EDIT_FIELD_MAP.forEach(function (pair) {
      const input = document.getElementById(pair[1]);
      if (input) input.value = member[pair[0]] || '';
    });

    document.getElementById('member-edit-alert').innerHTML = '';
    modal.hidden = false;

    const dialog = modal.querySelector('.admin-edit-dialog');
    if (dialog) dialog.scrollTop = 0;
  }

  function closeMemberEditModal() {
    if (!modal) return;
    modal.hidden = true;
    activeEdit = null;
  }

  // Reads newMembers/legacyMembers live (by closure) rather than a
  // snapshot, so these keep working correctly after loadMemberDirectory()
  // reassigns those arrays on refresh/save.
  function handleNewMemberEditClick(event) {
    const button = event.target.closest('[data-edit-source="new"]');
    if (!button) return;

    const key = button.getAttribute('data-edit-key');
    const member = newMembers.find(function (m) { return String(m.referenceNumber) === key; });
    if (member) openMemberEditModal('new', member);
  }

  function handleLegacyMemberEditClick(event) {
    const button = event.target.closest('[data-edit-source="legacy"]');
    if (!button) return;

    const key = button.getAttribute('data-edit-key');
    const member = legacyMembers.find(function (m) { return String(m.id) === key; });
    if (member) openMemberEditModal('legacy', member);
  }

  // Deactivating is a soft flag, not a delete -- see the backend routes
  // (PATCH .../deactivate on both sources). The member keeps their
  // membership number and full record, they just move from Newly
  // Accepted/Legacy Members + All Active Members into Deactivated Members.
  async function handleDeactivate(source, key) {
    const list = source === 'legacy' ? legacyMembers : newMembers;
    const member = list.find(function (m) {
      return String(source === 'legacy' ? m.id : m.referenceNumber) === key;
    });

    if (!member) return;

    const confirmed = await showSimpleConfirm({
      title: 'Deactivate Member',
      message:
          'Deactivate ' + (member.fullName || 'this member') + '? ' +
          'They will be removed from ' +
          (source === 'legacy' ? 'Legacy Members' : 'Newly Accepted') +
          ' and All Active Members, and will only appear under Deactivated ' +
          'Members from now on. Their membership number and full record are ' +
          'kept -- this does not delete anything, and there is currently no ' +
          'way to reactivate a member from this screen.',
      confirmText: 'Deactivate Member'
    });

    if (!confirmed) return;

    const endpoint = source === 'legacy'
        ? '/legacy-members/' + encodeURIComponent(member.id) + '/deactivate'
        : '/membership/admin/applications/' + encodeURIComponent(member.referenceNumber) + '/deactivate';

    try {
      const response = await fetch(SLNA_CONFIG.API_BASE_URL + endpoint, {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + getToken() }
      });

      if (!response.ok) throw new Error(await memberDirectoryParseApiError(response));

      closeMemberEditModal();
      showAlert('member-directory-alert', 'Member deactivated.', 'success');
      await loadMemberDirectory();
    } catch (error) {
      // Shown in the Edit popup, which is still open.
      showAlert('member-edit-alert', error.message || 'Could not deactivate this member.', 'error');
    }
  }

  const memberEditDeactivateButton = document.getElementById('member-edit-deactivate');

  if (memberEditDeactivateButton) {
    memberEditDeactivateButton.addEventListener('click', function () {
      if (!activeEdit || (activeEdit.source !== 'new' && activeEdit.source !== 'legacy')) return;

      handleDeactivate(
          activeEdit.source,
          String(activeEdit.source === 'legacy' ? activeEdit.id : activeEdit.referenceNumber)
      );
    });
  }

  function handleViewClick(event) {
    const button = event.target.closest('[data-view-source]');
    if (!button) return;

    const source = button.getAttribute('data-view-source');
    const key = button.getAttribute('data-view-key');
    const list = source === 'legacy' ? legacyMembers : newMembers;

    const member = list.find(function (m) {
      return String(source === 'legacy' ? m.id : m.referenceNumber) === key;
    });

    if (member) openViewMemberModal(source, member);
  }

  newTbody.addEventListener('click', handleNewMemberEditClick);
  legacyTbody.addEventListener('click', handleLegacyMemberEditClick);
  deactivatedTbody.addEventListener('click', handleViewClick);
  allTbody.addEventListener('click', handleViewClick);

  if (newSearchInput) newSearchInput.addEventListener('input', renderNewMembers);
  if (legacySearchInput) legacySearchInput.addEventListener('input', renderLegacyMembers);
  if (deactivatedSearchInput) deactivatedSearchInput.addEventListener('input', renderDeactivatedMembers);
  if (allSearchInput) allSearchInput.addEventListener('input', renderAllMembers);
  if (refreshButton) refreshButton.addEventListener('click', loadMemberDirectory);
  if (addLegacyMemberButton) addLegacyMemberButton.addEventListener('click', openAddLegacyMemberModal);
  if (addNewMemberButton) addNewMemberButton.addEventListener('click', openAddNewMemberModal);

  if (membershipNumberDisplay) {
    membershipNumberDisplay.addEventListener('input', function () {
      clearFieldError('member-edit-membership-number', 'member-edit-membership-number-error');
    });
  }

  const nameWithInitialsField = document.getElementById('member-edit-name-with-initials');
  if (nameWithInitialsField) {
    nameWithInitialsField.addEventListener('input', function () {
      clearFieldError('member-edit-name-with-initials', 'member-edit-name-with-initials-error');
    });
  }

  if (closeButton) closeButton.addEventListener('click', closeMemberEditModal);
  if (cancelButton) cancelButton.addEventListener('click', closeMemberEditModal);
  if (backdrop) backdrop.addEventListener('click', closeMemberEditModal);

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && modal && !modal.hidden) closeMemberEditModal();
  });

  if (downloadButton) {
    downloadButton.addEventListener('click', async function () {
      downloadButton.disabled = true;

      try {
        const response = await fetch(SLNA_CONFIG.API_BASE_URL + '/member-directory/export', {
          headers: { Authorization: 'Bearer ' + getToken() }
        });

        if (!response.ok) throw new Error(await memberDirectoryParseApiError(response));

        const blob = await response.blob();
        const blobUrl = URL.createObjectURL(blob);

        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = 'slna-member-directory.xlsx';
        document.body.appendChild(link);
        link.click();
        link.remove();

        window.setTimeout(function () { URL.revokeObjectURL(blobUrl); }, 60000);
      } catch (error) {
        showAlert('member-directory-alert', error.message || 'Could not generate the export.', 'error');
      } finally {
        downloadButton.disabled = false;
      }
    });
  }

  if (form) {
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (!activeEdit || activeEdit.source === 'view') return;

      const isLegacyCreate = activeEdit.source === 'legacy-create';
      const isNewMemberCreate = activeEdit.source === 'new-create';
      const isCreate = isLegacyCreate || isNewMemberCreate;

      const body = {};
      MEMBER_EDIT_FIELD_MAP.forEach(function (pair) {
        const input = document.getElementById(pair[1]);
        if (input) body[pair[0]] = input.value.trim();
      });

      if (isCreate && membershipNumberDisplay) {
        body.membershipNumber = membershipNumberDisplay.value.trim();
      }

      if (isCreate) {
        clearFieldError('member-edit-membership-number', 'member-edit-membership-number-error');
        clearFieldError('member-edit-name-with-initials', 'member-edit-name-with-initials-error');

        let hasError = false;

        if (!body.membershipNumber) {
          showFieldError('member-edit-membership-number', 'member-edit-membership-number-error', 'Membership Number is required.');
          hasError = true;
        }

        if (!body.nameWithInitials) {
          showFieldError('member-edit-name-with-initials', 'member-edit-name-with-initials-error', 'Name with Initials is required.');
          hasError = true;
        }

        if (hasError) return;
      }

      const endpoint = isLegacyCreate
          ? '/legacy-members'
          : isNewMemberCreate
              ? '/membership/admin/applications/manual'
              : activeEdit.source === 'legacy'
                  ? '/legacy-members/' + encodeURIComponent(activeEdit.id)
                  : '/membership/admin/applications/' + encodeURIComponent(activeEdit.referenceNumber) + '/details';

      const confirmed = await showSimpleConfirm({
        title: isLegacyCreate
            ? 'Add Legacy Member'
            : isNewMemberCreate
                ? 'Add New Member'
                : 'Update Member Details',
        message: isLegacyCreate
            ? 'Add ' + (body.nameWithInitials || 'this member') + ' as a legacy member?'
            : isNewMemberCreate
                ? 'Add ' + (body.nameWithInitials || 'this member') + ' as a newly accepted member? This will be marked as manually added.'
                : 'Save these changes to ' + (activeEdit.fullName || 'this member') + '\'s details?',
        confirmText: isCreate ? 'Add Member' : 'Save Changes',
        danger: false
      });

      if (!confirmed) return;

      const submitButton = form.querySelector('button[type="submit"]');
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Saving...';
      }

      try {
        const response = await fetch(SLNA_CONFIG.API_BASE_URL + endpoint, {
          method: isCreate ? 'POST' : 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + getToken()
          },
          body: JSON.stringify(body)
        });

        if (!response.ok) throw new Error(await memberDirectoryParseApiError(response));

        closeMemberEditModal();
        showAlert(
            'member-directory-alert',
            isLegacyCreate
                ? 'Legacy member added.'
                : isNewMemberCreate
                    ? 'New member added to the directory.'
                    : 'Member details updated.',
            'success'
        );
        await loadMemberDirectory();
      } catch (error) {
        showAlert('member-edit-alert', error.message || 'Could not save changes.', 'error');
      } finally {
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = 'Save Changes';
        }
      }
    });
  }

  setupSortableHeaders(newTbody.closest('table'), newSortState, renderNewMembers);
  setupSortableHeaders(legacyTbody.closest('table'), legacySortState, renderLegacyMembers);
  setupSortableHeaders(deactivatedTbody.closest('table'), deactivatedSortState, renderDeactivatedMembers);
  setupSortableHeaders(allTbody.closest('table'), allSortState, renderAllMembers);

  loadMemberDirectory();
}

// --- Executive Committee (Committees tab) ---
// The 10 seats are fixed by the SLNA constitution -- this only ever loads
// and updates the existing rows, it never adds or removes a seat.

async function execParseApiError(res) {
  try {
    const data = await res.json();
    if (data && data.error) return data.error;
  } catch (e) {
    // response wasn't JSON (rare) -- fall through to generic message
  }
  return 'Something went wrong (status ' + res.status + '). Please try again.';
}

function resolveExecMediaUrl(url) {
  if (!url) return null;
  const apiOrigin = SLNA_CONFIG.API_BASE_URL.replace(/\/api\/?$/, '');
  return /^https?:\/\//i.test(url) ? url : apiOrigin + url;
}

function renderExecMemberRow(member) {
  const photoUrl = resolveExecMediaUrl(member.photo_url);
  const inputId = 'exec-photo-' + member.slot_key;

  return (
    '<form class="exec-member-row" data-slot-key="' + escapeHtml(member.slot_key) + '">' +
      '<div class="exec-member-photo-col">' +
        '<div class="exec-member-photo">' +
          (photoUrl ? '<img src="' + photoUrl + '" alt="">' : '') +
        '</div>' +
        '<label class="btn btn-outline btn-sm file-input-trigger" for="' + inputId + '">Change Photo</label>' +
        '<input type="file" id="' + inputId + '" class="file-input-hidden exec-member-photo-input" accept="image/*">' +
      '</div>' +
      '<div class="exec-member-fields">' +
        '<div class="exec-member-role-title">' + escapeHtml(member.role_title) + '</div>' +
        '<input type="hidden" class="exec-member-role-title-input" value="' + escapeHtml(member.role_title) + '">' +
        '<div class="exec-member-fields-row">' +
          '<div class="form-group">' +
            '<label for="exec-name-' + escapeHtml(member.slot_key) + '">Name</label>' +
            '<input type="text" id="exec-name-' + escapeHtml(member.slot_key) + '" class="exec-member-name" value="' + escapeHtml(member.name) + '" required>' +
          '</div>' +
          '<div class="form-group">' +
            '<label for="exec-designation-' + escapeHtml(member.slot_key) + '">Designation</label>' +
            '<input type="text" id="exec-designation-' + escapeHtml(member.slot_key) + '" class="exec-member-designation" value="' + escapeHtml(member.designation || '') + '" placeholder="e.g. Nursing Officer">' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="exec-member-actions">' +
        '<button type="submit" class="btn btn-primary btn-sm">Save</button>' +
      '</div>' +
    '</form>'
  );
}

function initExecMemberRowHandlers() {
  document.querySelectorAll('.exec-member-row').forEach(function (row) {
    row.addEventListener('submit', async function (e) {
      e.preventDefault();

      const slotKey = row.dataset.slotKey;
      const roleTitle = row.querySelector('.exec-member-role-title-input').value;
      const name = row.querySelector('.exec-member-name').value.trim();
      const designation = row.querySelector('.exec-member-designation').value.trim();
      const photoInput = row.querySelector('.exec-member-photo-input');
      const submitButton = row.querySelector('button[type="submit"]');

      if (!name) {
        showAlert('exec-committee-members-alert', 'Name is required.', 'error');
        return;
      }

      const formData = new FormData();
      formData.append('role_title', roleTitle);
      formData.append('name', name);
      formData.append('designation', designation);
      if (photoInput.croppedBlob) {
        formData.append('photo', photoInput.croppedBlob, 'photo.jpg');
      } else if (photoInput.files[0]) {
        formData.append('photo', photoInput.files[0]);
      }

      submitButton.disabled = true;

      try {
        const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/executive-committee/' + encodeURIComponent(slotKey), {
          method: 'PUT',
          headers: { Authorization: 'Bearer ' + getToken() },
          body: formData
        });

        if (!res.ok) throw new Error(await execParseApiError(res));

        showAlert('exec-committee-members-alert', escapeHtml(roleTitle) + ' updated.', 'success');
        await loadExecCommitteeMembers();
      } catch (err) {
        showAlert('exec-committee-members-alert', err.message || 'Could not save this committee member.', 'error');
      } finally {
        submitButton.disabled = false;
      }
    });

    row.querySelector('.exec-member-photo-input').addEventListener('change', function (e) {
      const file = e.target.files && e.target.files[0];
      if (file) openExecPhotoCropModal(file, row);
    });
  });
}

// --- Photo crop modal (used by the Executive Committee photo picker) ---
// A seat's "Change Photo" input opens this shared modal instead of
// uploading the raw file straight away, so the admin can frame the face
// before it's saved. The cropped result is stashed on the row's file
// input (`.croppedBlob`) and used in place of the raw file when the row
// is submitted.

let execPhotoCropper = null;
let execPhotoCropTargetRow = null;

function openExecPhotoCropModal(file, row) {
  const modal = document.getElementById('exec-photo-crop-modal');
  const image = document.getElementById('exec-photo-crop-image');
  if (!modal || !image) return;

  execPhotoCropTargetRow = row;

  const reader = new FileReader();
  reader.onload = function (e) {
    image.src = e.target.result;
    modal.hidden = false;

    if (execPhotoCropper) {
      execPhotoCropper.destroy();
    }

    execPhotoCropper = new Cropper(image, {
      aspectRatio: 1,
      viewMode: 1,
      dragMode: 'move',
      autoCropArea: 0.9,
      background: false,
      guides: false
    });
  };
  reader.readAsDataURL(file);
}

function closeExecPhotoCropModal(resetInput) {
  const modal = document.getElementById('exec-photo-crop-modal');
  if (modal) modal.hidden = true;

  if (execPhotoCropper) {
    execPhotoCropper.destroy();
    execPhotoCropper = null;
  }

  if (resetInput && execPhotoCropTargetRow) {
    const input = execPhotoCropTargetRow.querySelector('.exec-member-photo-input');
    if (input) input.value = '';
  }

  execPhotoCropTargetRow = null;
}

function initExecPhotoCropModal() {
  const modal = document.getElementById('exec-photo-crop-modal');
  if (!modal) return;

  document.getElementById('exec-photo-crop-cancel').addEventListener('click', function () {
    closeExecPhotoCropModal(true);
  });

  document.getElementById('exec-photo-crop-backdrop').addEventListener('click', function () {
    closeExecPhotoCropModal(true);
  });

  document.getElementById('exec-photo-crop-confirm').addEventListener('click', function () {
    if (!execPhotoCropper || !execPhotoCropTargetRow) return;

    const row = execPhotoCropTargetRow;
    const canvas = execPhotoCropper.getCroppedCanvas({ width: 480, height: 480 });

    if (!canvas) return;

    canvas.toBlob(function (blob) {
      if (!blob) return;

      const input = row.querySelector('.exec-member-photo-input');
      if (input) input.croppedBlob = blob;

      const photoEl = row.querySelector('.exec-member-photo');
      if (photoEl) {
        photoEl.innerHTML = '<img src="' + URL.createObjectURL(blob) + '" alt="">';
      }

      closeExecPhotoCropModal(false);
    }, 'image/jpeg', 0.92);
  });
}

async function loadExecCommitteeMembers() {
  const listEl = document.getElementById('exec-committee-members-list');
  if (!listEl) return;

  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/executive-committee');
    if (!res.ok) throw new Error('bad status');
    const data = await res.json();

    if (!data.members || !data.members.length) {
      listEl.innerHTML = '<div class="empty-table-state">No committee members found. Run the exec-committee migration on the backend.</div>';
      return;
    }

    listEl.innerHTML = data.members.map(renderExecMemberRow).join('');
    initExecMemberRowHandlers();

    if (data.settings) {
      const startInput = document.getElementById('exec-term-start-year');
      if (startInput && !startInput.value) {
        document.getElementById('exec-term-start-year').value = data.settings.term_start_year;
        document.getElementById('exec-term-end-year').value = data.settings.term_end_year;
        document.getElementById('exec-agm-number').value = data.settings.agm_number;
        document.getElementById('exec-agm-date').value = data.settings.agm_date;
        document.getElementById('exec-agm-venue').value = data.settings.agm_venue || '';
      }
    }
  } catch (err) {
    listEl.innerHTML = '<div class="empty-table-state">Could not load committee members. Is the backend server running?</div>';
  }
}

function initExecCommitteeSettingsForm() {
  const form = document.getElementById('exec-committee-settings-form');
  if (!form) return;

  form.addEventListener('submit', async function (e) {
    e.preventDefault();

    const payload = {
      term_start_year: document.getElementById('exec-term-start-year').value,
      term_end_year: document.getElementById('exec-term-end-year').value,
      agm_number: document.getElementById('exec-agm-number').value,
      agm_date: document.getElementById('exec-agm-date').value,
      agm_venue: document.getElementById('exec-agm-venue').value
    };

    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;

    try {
      const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/executive-committee/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + getToken()
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) throw new Error(await execParseApiError(res));

      showAlert('exec-committee-settings-alert', 'Term and AGM details updated.', 'success');
    } catch (err) {
      showAlert('exec-committee-settings-alert', err.message || 'Could not save term and AGM details.', 'error');
    } finally {
      submitButton.disabled = false;
    }
  });
}

function initExecCommitteeAdmin() {
  if (!document.getElementById('maintab-committees')) return;
  initExecCommitteeSettingsForm();
  initExecPhotoCropModal();
  loadExecCommitteeMembers();
}

// --- Sub Committees (Committees tab) ---
// The 7 committees and their 5 seats each are fixed -- this only ever
// loads and updates the existing rows, it never adds or removes a
// committee or a seat. Unlike the Executive Committee, members have no
// photo, so there's no file upload here -- just name and designation.

let subCommitteesCache = [];
let activeSubCommitteeKey = null;

function renderSubCommitteePicker() {
  const picker = document.getElementById('subcom-picker');
  if (!picker) return;

  picker.innerHTML = subCommitteesCache.map(function (committee) {
    const isActive = committee.slot_key === activeSubCommitteeKey;
    const number = String(committee.display_order).padStart(2, '0');

    return (
      '<button type="button" class="subcom-pick-btn' + (isActive ? ' active' : '') + '" data-committee-key="' + escapeHtml(committee.slot_key) + '">' +
        '<span class="subcom-pick-number">' + number + '</span>' +
        escapeHtml(committee.name) +
      '</button>'
    );
  }).join('');

  picker.querySelectorAll('.subcom-pick-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      activeSubCommitteeKey = btn.dataset.committeeKey;
      renderSubCommitteePicker();
      renderSubCommitteeDetail();
    });
  });
}

function renderSubCommitteeMemberRow(member) {
  return (
    '<form class="subcom-member-row" data-member-id="' + member.id + '">' +
      '<div class="subcom-member-index">' + member.display_order + '</div>' +
      '<div class="subcom-member-fields">' +
        '<div class="form-group">' +
          '<label for="subcom-name-' + member.id + '">Name</label>' +
          '<input type="text" id="subcom-name-' + member.id + '" class="subcom-member-name" value="' + escapeHtml(member.name) + '" required>' +
        '</div>' +
        '<div class="form-group">' +
          '<label for="subcom-designation-' + member.id + '">Designation</label>' +
          '<input type="text" id="subcom-designation-' + member.id + '" class="subcom-member-designation" value="' + escapeHtml(member.designation || '') + '">' +
        '</div>' +
      '</div>' +
      '<div class="subcom-member-actions">' +
        '<button type="submit" class="btn btn-primary btn-sm">Save</button>' +
      '</div>' +
    '</form>'
  );
}

function initSubCommitteeMemberRowHandlers() {
  document.querySelectorAll('.subcom-member-row').forEach(function (row) {
    row.addEventListener('submit', async function (e) {
      e.preventDefault();

      const memberId = Number(row.dataset.memberId);
      const name = row.querySelector('.subcom-member-name').value.trim();
      const designation = row.querySelector('.subcom-member-designation').value.trim();
      const submitButton = row.querySelector('button[type="submit"]');

      if (!name) {
        showAlert('subcom-alert', 'Name is required.', 'error');
        return;
      }

      submitButton.disabled = true;

      try {
        const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/sub-committees/members/' + encodeURIComponent(memberId), {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + getToken()
          },
          body: JSON.stringify({ name: name, designation: designation })
        });

        if (!res.ok) throw new Error(await execParseApiError(res));

        const data = await res.json();

        const committee = subCommitteesCache.find(function (c) { return c.slot_key === activeSubCommitteeKey; });
        const member = committee && committee.members.find(function (m) { return m.id === memberId; });

        if (member) {
          member.name = data.member.name;
          member.designation = data.member.designation;
        }

        showAlert('subcom-alert', 'Committee member updated.', 'success');
      } catch (err) {
        showAlert('subcom-alert', err.message || 'Could not save this committee member.', 'error');
      } finally {
        submitButton.disabled = false;
      }
    });
  });
}

function renderSubCommitteeDetail() {
  const detail = document.getElementById('subcom-detail');
  if (!detail) return;

  const committee = subCommitteesCache.find(function (c) { return c.slot_key === activeSubCommitteeKey; });

  if (!committee) {
    detail.hidden = true;
    return;
  }

  detail.hidden = false;
  document.getElementById('subcom-detail-name').textContent = committee.name;
  document.getElementById('subcom-detail-description').textContent = committee.description || '';
  document.getElementById('subcom-members-list').innerHTML = committee.members.map(renderSubCommitteeMemberRow).join('');
  initSubCommitteeMemberRowHandlers();
}

async function loadSubCommittees() {
  const picker = document.getElementById('subcom-picker');
  if (!picker) return;

  try {
    const res = await fetch(SLNA_CONFIG.API_BASE_URL + '/sub-committees');
    if (!res.ok) throw new Error('bad status');
    subCommitteesCache = await res.json();

    if (!subCommitteesCache.length) {
      picker.innerHTML = '<div class="empty-table-state">No sub committees found. Run the sub-committees migration on the backend.</div>';
      return;
    }

    if (!activeSubCommitteeKey || !subCommitteesCache.some(function (c) { return c.slot_key === activeSubCommitteeKey; })) {
      activeSubCommitteeKey = subCommitteesCache[0].slot_key;
    }

    renderSubCommitteePicker();
    renderSubCommitteeDetail();
  } catch (err) {
    picker.innerHTML = '<div class="empty-table-state">Could not load sub committees. Is the backend server running?</div>';
  }
}

function initSubCommitteesAdmin() {
  if (!document.getElementById('tab-sub-committees')) return;
  loadSubCommittees();
}

// ---- AdminPopup: admin cards shown as a popup over the page ----
// A card with the class "is-overlay" is drawn as a popup (css/style.css). This
// adds the dimmed backdrop, stops the page behind from scrolling, and closes
// the card through its own Close button on Escape or a click outside it, so
// each card's existing close logic still runs.
(function () {
  const POPUP_CARDS = [
    ['membership-review-card', 'close-membership-review'],
    ['md-detail-card', 'md-detail-close']
  ];

  function setup() {
    const cards = POPUP_CARDS.map(function (ids) {
      return { card: document.getElementById(ids[0]), close: document.getElementById(ids[1]) };
    }).filter(function (c) { return c.card && c.close; });
    if (!cards.length) return;

    const backdrop = document.createElement('div');
    backdrop.className = 'admin-overlay-backdrop';
    backdrop.hidden = true;
    document.body.appendChild(backdrop);

    let returnFocus = null;

    function openPopup() {
      return cards.find(function (c) {
        return c.card.classList.contains('is-overlay') && !c.card.hidden;
      });
    }

    function sync() {
      const open = openPopup();
      const wasOpen = !backdrop.hidden;
      backdrop.hidden = !open;
      document.body.classList.toggle('admin-overlay-open', !!open);

      cards.forEach(function (c) {
        if (open && c === open) {
          c.card.setAttribute('role', 'dialog');
          c.card.setAttribute('aria-modal', 'true');
          c.card.tabIndex = -1;
        } else {
          c.card.removeAttribute('role');
          c.card.removeAttribute('aria-modal');
        }
      });

      if (open && !wasOpen) {
        returnFocus = document.activeElement;
        open.card.scrollTop = 0;
        open.card.focus({ preventScroll: true });
      } else if (!open && wasOpen && returnFocus && document.contains(returnFocus)) {
        returnFocus.focus({ preventScroll: true });
      }
    }

    // Another dialog (confirm, edit, payment, receipt viewer) sits on top.
    function dialogOnTop() {
      if (document.querySelector('.admin-confirm-modal:not([hidden])')) return true;
      return Array.prototype.some.call(document.querySelectorAll('.lightbox-overlay'), function (el) {
        return getComputedStyle(el).display !== 'none';
      });
    }

    cards.forEach(function (c) {
      new MutationObserver(sync).observe(c.card, { attributes: true, attributeFilter: ['hidden', 'class'] });
    });

    backdrop.addEventListener('click', function () {
      const open = openPopup();
      if (open) open.close.click();
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      const open = openPopup();
      if (!open || dialogOnTop()) return;
      open.close.click();
    });

    sync();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setup);
  } else {
    setup();
  }
})();
