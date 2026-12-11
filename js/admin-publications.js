// js/admin-publications.js
// Admin dashboard: Research & Publications. One sub-tab per type (research
// papers, SLNA Journal, newsletters, annual reports, guidelines): a list with Edit and
// Delete, and one Add / Edit popup whose fields follow the type.
// When a PDF is uploaded without a cover image, the first page of the PDF is
// turned into the cover here in the browser (PDF.js, loaded only when needed).
// Talks to /api/publications (routes/publications.js).
// Uses showSimpleConfirm, showAlert, escapeHtml (js/admin-panel.js) and
// getToken (js/admin-auth.js).

(function () {
  var API = SLNA_CONFIG.API_BASE_URL;
  var ORIGIN = API.replace(/\/api\/?$/, '');
  var PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  var PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  var panel = document.getElementById('maintab-publications');
  if (!panel) return;

  // Per type: names, field labels and help, and the public page.
  var TYPES = {
    research: {
      one: 'Research Publication', add: 'Add Research Publication', page: 'research-publications.html', pageName: 'Research Publications',
      description: 'Summary', dateLabel: 'Publication date *', firstColumn: 'Type'
    },
    journal: {
      one: 'Journal Issue', add: 'Add Journal Issue', page: 'slna-journal.html', pageName: 'SLNA Journal',
      description: 'Description', issueLabel: 'Volume / issue', issueHelp: 'e.g. Volume 5, Issue 2', dateLabel: 'Publication date *', firstColumn: 'Cover'
    },
    newsletter: {
      one: 'Newsletter', add: 'Add Newsletter', page: 'newsletters.html', pageName: 'Newsletters',
      description: 'Description', issueLabel: 'Issue', issueHelp: 'e.g. January 2027 or Issue 12', dateLabel: 'Publication date *', firstColumn: 'Cover'
    },
    annual_report: {
      one: 'Annual Report', add: 'Add Annual Report', page: 'annual-reports.html', pageName: 'Annual Reports',
      description: 'Summary', issueLabel: 'Report year *', issueHelp: 'e.g. 2025 or 2024/25', dateLabel: 'Date published *', firstColumn: 'Cover'
    },
    guideline: {
      one: 'Guideline', add: 'Add Guideline', page: 'research-publications.html', pageName: 'Research Publications (Guidelines)',
      description: 'Description', issueLabel: 'Version', issueHelp: 'e.g. Version 1.0 (December 2026)', dateLabel: 'Date issued *', firstColumn: 'Version'
    }
  };

  // Types shown with a cover image (research papers and guidelines have none).
  var HAS_COVER = { journal: true, newsletter: true, annual_report: true };

  // Research papers: why SLNA may publish them (routes/publications.js RIGHTS).
  var RIGHTS = {
    slna_original: 'Original work submitted to SLNA',
    open_access: 'Published elsewhere, open access',
    permission: 'Published elsewhere, with permission',
    link_only: 'Published elsewhere, link only'
  };
  var SUMMARY_MAX_WORDS = 100;

  // Guideline attachments: the form ids are pub-<kind>, pub-current-<kind>,
  // pub-remove-<kind> and pub-remove-<kind>-row.
  var ATTACHMENTS = { template: 'Word template', declaration: 'Declaration form' };
  function wordCount(text) { return (String(text || '').trim().match(/\S+/g) || []).length; }

  var type = 'research';
  var items = [];
  var editing = null; // the item being edited, or null when adding
  var opener = null; // the button that opened the popup (focus returns there)

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (v) { return escapeHtml(v == null ? '' : String(v)); };

  function fmtDate(value) {
    if (!value) return '—';
    var d = new Date(String(value).slice(0, 10) + 'T00:00:00');
    return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function fmtSize(bytes) {
    if (!bytes) return '';
    return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function media(url) { return url && url.indexOf('/uploads/') === 0 ? ORIGIN + url : url; }

  async function api(method, path, body) {
    var options = { method: method, headers: { Authorization: 'Bearer ' + getToken() } };
    if (body !== undefined) options.body = body; // FormData
    var response = await fetch(API + '/publications' + path, options);
    var data = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      throw new Error(data.error || data.message ||
        (response.status === 401 ? 'Your session has expired. Please log in again.' : 'Request failed (' + response.status + ').'));
    }
    return data;
  }

  // ---------- list ----------

  async function load() {
    var tbody = $('pub-table-body');
    tbody.innerHTML = '<tr><td colspan="6" class="empty-table-state">Loading&hellip;</td></tr>';
    try {
      var data = await api('GET', '/admin/list?type=' + type);
      items = data.publications;
      Object.keys(data.counts || {}).forEach(function (t) {
        var el = panel.querySelector('[data-pub-count="' + t + '"]');
        if (el) el.textContent = data.counts[t];
      });
      render();
    } catch (err) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-table-state">' + esc(err.message) + '</td></tr>';
    }
  }

  function render() {
    var cfg = TYPES[type];
    $('pub-col-first').textContent = cfg.firstColumn;
    var tbody = $('pub-table-body');
    if (!items.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-table-state">Nothing here yet. Use &ldquo;' + esc(cfg.add) + '&rdquo; to add the first one.</td></tr>';
      return;
    }
    tbody.innerHTML = items.map(function (p) {
      var first = type === 'research'
        ? '<span class="pub-type-chip">' + esc(p.researchType || '—') + '</span>'
        : type === 'guideline'
        ? '<span class="pub-type-chip" title="' + esc(p.issueLabel || '') + '">' + esc(String(p.issueLabel || 'Guideline').replace(/\s*\(.*\)\s*$/, '')) + '</span>'
        : (p.coverUrl
          ? '<img class="pub-thumb" src="' + esc(media(p.coverUrl)) + '" alt="" loading="lazy">'
          : '<span class="pub-thumb pub-thumb-empty" aria-label="No cover">PDF</span>');
      var sub = type === 'research'
        ? [p.authors, RIGHTS[p.rightsBasis]].filter(Boolean).join(' · ')
        : (type === 'guideline' ? p.description : p.issueLabel);
      var file = p.hasPdf
        ? '<a href="' + esc(media(p.pdfPath)) + '" target="_blank" rel="noopener">View PDF</a>' +
          (p.pdfSize ? '<br><span class="admin-muted">' + esc(fmtSize(p.pdfSize)) + '</span>' : '')
        : (p.externalUrl ? '<a href="' + esc(p.externalUrl) + '" target="_blank" rel="noopener">Link &#8599;</a>' : '—');
      Object.keys(ATTACHMENTS).forEach(function (kind) {
        if (p.attachments && p.attachments[kind]) {
          file += '<br><a href="' + esc(media(p.attachmentPaths[kind])) + '">' + esc(ATTACHMENTS[kind]) + '</a>';
        }
      });
      var status = p.isPublished
        ? '<span class="application-status status-approved">Published</span>'
        : '<span class="application-status status-pending">Draft</span>';
      return '<tr>' +
        '<td>' + first + '</td>' +
        '<td><strong>' + esc(p.title) + '</strong>' + (sub ? '<br><span class="admin-muted">' + esc(sub) + '</span>' : '') + '</td>' +
        '<td>' + esc(fmtDate(p.publishedOn)) + '</td>' +
        '<td>' + file + '</td>' +
        '<td>' + status + '</td>' +
        '<td><div class="pub-row-actions">' +
          '<button type="button" class="btn btn-outline btn-sm" data-pub-edit="' + p.id + '">Edit</button>' +
          '<button type="button" class="btn btn-danger btn-sm" data-pub-delete="' + p.id + '">Delete</button>' +
        '</div></td>' +
      '</tr>';
    }).join('');
  }

  // The title box shows two rows so long titles are readable, but a title is
  // one line: Enter does not add a line break.
  $('pub-title').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') e.preventDefault();
  });

  $('pub-table-body').addEventListener('click', function (e) {
    var edit = e.target.closest('[data-pub-edit]');
    if (edit) return openModal(items.find(function (p) { return p.id === Number(edit.getAttribute('data-pub-edit')); }), edit);
    var del = e.target.closest('[data-pub-delete]');
    if (del) return remove(items.find(function (p) { return p.id === Number(del.getAttribute('data-pub-delete')); }));
  });

  function switchType(next) {
    type = next;
    panel.querySelectorAll('[data-pub-type]').forEach(function (b) {
      var on = b.getAttribute('data-pub-type') === type;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    $('pub-add').textContent = TYPES[type].add;
    $('pub-public-page').href = TYPES[type].page;
    $('pub-public-page').textContent = TYPES[type].pageName;
    $('pub-alert').innerHTML = '';
    load();
  }

  panel.querySelectorAll('[data-pub-type]').forEach(function (b) {
    b.addEventListener('click', function () { switchType(b.getAttribute('data-pub-type')); });
  });

  // ---------- delete ----------

  async function remove(p) {
    if (!p) return;
    var ok = await showSimpleConfirm({
      title: 'Delete ' + TYPES[type].one.toLowerCase() + '?',
      message: '"' + p.title + '" and its files will be removed from the website. This cannot be undone.',
      confirmText: 'Delete',
      danger: true
    });
    if (!ok) return;
    try {
      var data = await api('DELETE', '/' + p.id);
      showAlert('pub-alert', esc(data.message || 'Deleted.'), 'success');
      load();
    } catch (err) {
      showAlert('pub-alert', esc(err.message), 'error');
    }
  }

  // ---------- add / edit popup ----------

  var modal = $('pub-modal');
  var form = $('pub-form');

  function setVisible(el, show) {
    el.hidden = !show;
    el.querySelectorAll('input, select, textarea').forEach(function (input) { input.disabled = !show; });
  }

  function openModal(p, trigger) {
    var cfg = TYPES[type];
    editing = p || null;
    opener = trigger || document.activeElement;
    form.reset();
    $('pub-form-alert').innerHTML = '';
    $('pub-modal-title').textContent = (editing ? 'Edit ' : 'Add ') + cfg.one;
    $('pub-save').textContent = editing ? 'Save Changes' : cfg.add;

    form.querySelectorAll('[data-pub-only]').forEach(function (el) { setVisible(el, el.getAttribute('data-pub-only') === type); });
    form.querySelectorAll('[data-pub-hide]').forEach(function (el) { setVisible(el, el.getAttribute('data-pub-hide').split(' ').indexOf(type) === -1); });

    $('pub-description-label').textContent = cfg.description;
    $('pub-date-label').textContent = cfg.dateLabel;
    if (cfg.issueLabel) {
      $('pub-issue-label-text').textContent = cfg.issueLabel;
      $('pub-issue-help').textContent = cfg.issueHelp;
    }
    $('pub-pdf-label').textContent = type === 'research' ? 'PDF file' : 'PDF file' + (editing ? '' : ' *');
    $('pub-pdf-help').textContent = editing && editing.hasPdf
      ? 'Choose a file only to replace the current PDF (up to 30 MB).'
      : (type === 'research' ? 'PDF, up to 30 MB. Or give a DOI or link above.' : 'PDF, up to 30 MB.');

    var v = editing || {};
    $('pub-title').value = v.title || '';
    $('pub-authors').value = v.authors || '';
    $('pub-research-type').value = v.researchType || '';
    $('pub-issue-label').value = v.issueLabel || '';
    $('pub-date').value = v.publishedOn || today();
    $('pub-published-in').value = v.publishedIn || '';
    $('pub-description').value = v.description || '';
    $('pub-keywords').value = v.keywords || '';
    $('pub-external-url').value = v.externalUrl || '';
    $('pub-rights').value = v.rightsBasis || '';
    $('pub-published').checked = editing ? editing.isPublished : true;

    var currentPdf = $('pub-current-pdf');
    currentPdf.hidden = !(editing && editing.hasPdf);
    currentPdf.innerHTML = editing && editing.hasPdf
      ? 'Current file: <strong>' + esc(editing.pdfName || 'PDF') + '</strong>' + (editing.pdfSize ? ' (' + esc(fmtSize(editing.pdfSize)) + ')' : '')
      : '';
    $('pub-remove-pdf-row').hidden = !(editing && editing.hasPdf && type === 'research');

    Object.keys(ATTACHMENTS).forEach(function (kind) {
      var current = editing && type === 'guideline' && editing.attachments ? editing.attachments[kind] : null;
      var box = $('pub-current-' + kind);
      box.hidden = !current;
      box.innerHTML = current
        ? 'Current file: <strong>' + esc(current.name || 'Word file') + '</strong>' + (current.size ? ' (' + esc(fmtSize(current.size)) + ')' : '')
        : '';
      $('pub-remove-' + kind + '-row').hidden = !current;
    });

    var currentCover = $('pub-current-cover');
    var hasCover = Boolean(editing && editing.coverUrl && HAS_COVER[type]);
    currentCover.hidden = !hasCover;
    currentCover.innerHTML = hasCover ? '<img src="' + esc(media(editing.coverUrl)) + '" alt="Current cover">' : '';
    $('pub-remove-cover-row').hidden = !hasCover;

    $('pub-abstract-help').hidden = type !== 'research';
    updateWordCount();
    syncRights();

    modal.hidden = false;
    document.documentElement.style.overflow = 'hidden';
    setTimeout(function () { $('pub-title').focus(); }, 30);
  }

  // Summary: live "60 / 100 words" for research papers.
  function updateWordCount() {
    var el = $('pub-word-count');
    if (type !== 'research') { el.hidden = true; return; }
    var n = wordCount($('pub-description').value);
    el.hidden = false;
    el.textContent = n + ' / ' + SUMMARY_MAX_WORDS + ' words' + (n > SUMMARY_MAX_WORDS ? ' — please shorten the summary' : '');
    el.classList.toggle('pub-word-count-over', n > SUMMARY_MAX_WORDS);
  }
  $('pub-description').addEventListener('input', updateWordCount);

  // "Link only" papers have no PDF on the site.
  function syncRights() {
    if (type !== 'research') return;
    var linkOnly = $('pub-rights').value === 'link_only';
    $('pub-pdf').disabled = linkOnly;
    if (linkOnly) $('pub-pdf').value = '';
    $('pub-remove-pdf-row').hidden = linkOnly || !(editing && editing.hasPdf);
    $('pub-pdf-help').textContent = linkOnly
      ? (editing && editing.hasPdf
        ? 'Link-only papers have no PDF on the site: the current PDF will be removed when you save.'
        : 'Link-only papers have no PDF on the site. Readers follow the DOI or link above.')
      : (editing && editing.hasPdf
        ? 'Choose a file only to replace the current PDF (up to 30 MB).'
        : 'PDF, up to 30 MB. Or give a DOI or link above.');
  }
  $('pub-rights').addEventListener('change', syncRights);

  function closeModal() {
    if (modal.hidden) return;
    modal.hidden = true;
    document.documentElement.style.overflow = '';
    editing = null;
    if (opener && opener.focus && document.body.contains(opener)) opener.focus();
  }

  $('pub-add').addEventListener('click', function (e) { openModal(null, e.currentTarget); });
  $('pub-modal-close').addEventListener('click', closeModal);
  $('pub-cancel').addEventListener('click', closeModal);
  modal.querySelector('.admin-confirm-backdrop').addEventListener('click', closeModal);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modal.hidden && document.getElementById('admin-simple-confirm-modal').hidden) closeModal();
  });

  function fail(input, text) {
    showAlert('pub-form-alert', esc(text), 'error');
    if (input) setTimeout(function () { input.focus(); }, 320);
    return false;
  }

  // Client-side checks (the server checks again).
  function validate() {
    var title = $('pub-title').value.replace(/\s+/g, ' ').trim();
    var pdf = $('pub-pdf').files[0];
    var cover = HAS_COVER[type] ? $('pub-cover').files[0] : null;
    var link = $('pub-external-url').value.trim();
    var rights = $('pub-rights').value;
    var keepsPdf = editing && editing.hasPdf && !$('pub-remove-pdf').checked && !(type === 'research' && rights === 'link_only');

    if (!title) return fail($('pub-title'), 'Please enter the title.');
    if (type === 'research' && !$('pub-authors').value.trim()) return fail($('pub-authors'), 'Please enter the authors.');
    if (type === 'annual_report' && !$('pub-issue-label').value.trim()) return fail($('pub-issue-label'), 'Please enter the report year.');
    if (!$('pub-date').value) return fail($('pub-date'), 'Please enter the publication date.');
    if (type === 'research') {
      var words = wordCount($('pub-description').value);
      if (words > SUMMARY_MAX_WORDS) return fail($('pub-description'), 'The summary must be ' + SUMMARY_MAX_WORDS + ' words or fewer (it has ' + words + ').');
      if (!rights) return fail($('pub-rights'), 'Please choose the publishing rights for this paper.');
      if (rights !== 'slna_original' && !link) return fail($('pub-external-url'), 'A paper published elsewhere needs its DOI or link, so readers can find the original.');
    }
    if (link && !/^https?:\/\/\S+$/i.test(link)) return fail($('pub-external-url'), 'The DOI or link must be a full web address starting with https://');
    if (pdf && pdf.type !== 'application/pdf' && !/\.pdf$/i.test(pdf.name)) return fail($('pub-pdf'), 'The file must be a PDF.');
    if (pdf && pdf.size > 30 * 1024 * 1024) return fail($('pub-pdf'), 'The PDF must be 30 MB or smaller.');
    if (cover && !/^image\/(jpeg|png|webp)$/.test(cover.type)) return fail($('pub-cover'), 'The cover must be a JPEG, PNG or WEBP image.');
    if (type === 'guideline') {
      var kinds = Object.keys(ATTACHMENTS);
      for (var k = 0; k < kinds.length; k += 1) {
        var attached = $('pub-' + kinds[k]).files[0];
        var label = ATTACHMENTS[kinds[k]];
        if (attached && !/\.docx?$/i.test(attached.name)) return fail($('pub-' + kinds[k]), 'The ' + label.toLowerCase() + ' must be a Word file (.docx or .doc).');
        if (attached && attached.size > 30 * 1024 * 1024) return fail($('pub-' + kinds[k]), 'The ' + label.toLowerCase() + ' must be 30 MB or smaller.');
      }
    }
    if (cover && cover.size > 30 * 1024 * 1024) return fail($('pub-cover'), 'The cover image must be 30 MB or smaller.');
    if (!pdf && !keepsPdf) {
      if (type !== 'research') return fail($('pub-pdf'), 'Please choose the PDF file.');
      if (!link) return fail($('pub-pdf'), 'Please upload the paper as a PDF, or give its DOI or link.');
    }
    return true;
  }

  // ---------- automatic cover from the PDF's first page ----------

  var pdfjsLoading = null;
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!pdfjsLoading) {
      pdfjsLoading = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.src = PDFJS;
        script.onload = function () {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
          resolve(window.pdfjsLib);
        };
        script.onerror = function () { pdfjsLoading = null; reject(new Error('PDF.js could not load')); };
        document.head.appendChild(script);
      });
    }
    return pdfjsLoading;
  }

  async function coverFromPdf(file) {
    var pdfjs = await loadPdfJs();
    var pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    try {
      var page = await pdf.getPage(1);
      var natural = page.getViewport({ scale: 1 });
      var viewport = page.getViewport({ scale: 900 / natural.width });
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: viewport }).promise;
      var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.85); });
      return blob ? new File([blob], 'cover-' + file.name.replace(/\.pdf$/i, '') + '.jpg', { type: 'image/jpeg' }) : null;
    } finally {
      pdf.destroy();
    }
  }

  // ---------- save ----------

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    $('pub-form-alert').innerHTML = '';
    if (!validate()) return;

    var fd = new FormData();
    fd.append('type', type);
    fd.append('title', $('pub-title').value.replace(/\s+/g, ' ').trim());
    fd.append('published_on', $('pub-date').value);
    fd.append('description', $('pub-description').value.trim());
    fd.append('is_published', $('pub-published').checked ? 'true' : 'false');
    if (type === 'research') {
      fd.append('authors', $('pub-authors').value.trim());
      fd.append('research_type', $('pub-research-type').value);
      fd.append('published_in', $('pub-published-in').value.trim());
      fd.append('keywords', $('pub-keywords').value.trim());
      fd.append('external_url', $('pub-external-url').value.trim());
      fd.append('rights_basis', $('pub-rights').value);
      if (editing && $('pub-remove-pdf').checked) fd.append('remove_pdf', 'true');
    } else {
      fd.append('issue_label', $('pub-issue-label').value.trim());
    }
    if (type === 'guideline') {
      Object.keys(ATTACHMENTS).forEach(function (kind) {
        var attached = $('pub-' + kind).files[0];
        if (attached) fd.append(kind, attached, attached.name);
        else if (editing && $('pub-remove-' + kind).checked) fd.append('remove_' + kind, 'true');
      });
    }

    var pdf = $('pub-pdf').files[0];
    var cover = HAS_COVER[type] ? $('pub-cover').files[0] : null;
    var removeCover = editing && $('pub-remove-cover').checked;
    if (removeCover) fd.append('remove_cover', 'true');

    var button = $('pub-save');
    var label = button.textContent;
    button.disabled = true;
    try {
      // No cover chosen and none kept: use the PDF's first page.
      var needsCover = HAS_COVER[type] && !cover && (!editing || !editing.coverUrl || removeCover);
      if (needsCover && pdf) {
        button.textContent = 'Making cover…';
        try { cover = await coverFromPdf(pdf); } catch (err) { cover = null; /* saved without a cover; the site shows a text cover */ }
        if (cover && removeCover) fd.delete('remove_cover');
      }
      if (pdf) fd.append('pdf', pdf, pdf.name);
      if (cover) fd.append('cover', cover, cover.name);

      button.textContent = pdf ? 'Uploading…' : 'Saving…';
      var data = await api(editing ? 'PUT' : 'POST', editing ? '/' + editing.id : '', fd);
      closeModal();
      showAlert('pub-alert', esc(data.message || 'Saved.'), 'success');
      load();
    } catch (err) {
      showAlert('pub-form-alert', esc(err.message), 'error');
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  // Load when the section is first opened.
  var loaded = false;
  document.querySelector('.main-tab-btn[data-maintab="maintab-publications"]').addEventListener('click', function () {
    if (!loaded) { loaded = true; switchType(type); }
  });
  if (panel.classList.contains('active')) { loaded = true; switchType(type); }
})();
