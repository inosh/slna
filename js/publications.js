// js/publications.js
// Research & Publications pages. One script for all four; the page says which
// with <div id="publications-root" data-pub-type="...">:
//   journal, newsletter -> page-turning reader (the newest issue, or ?issue=<id>)
//                          plus an "All issues" grid. PDF.js renders each PDF
//                          page to an image, StPageFlip turns them; "Zoom in to
//                          read" shows one page large and sharp. (As on SLICNA.)
//   annual_report       -> report cards, newest first: read online / download.
//   research            -> searchable list of papers with type / year filters,
//                          abstract, keywords, PDF and DOI links.
// Data: GET /api/publications?type=...  PDFs: GET /api/publications/:id/file
// (streamed by the API, so the reader needs no CORS setup on the R2 bucket).
(function () {
  'use strict';

  var root = document.getElementById('publications-root');
  if (!root) return;

  var TYPE = root.getAttribute('data-pub-type');
  var API = SLNA_CONFIG.API_BASE_URL;
  var ORIGIN = API.replace(/\/api\/?$/, '');
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var NAMES = {
    journal: { brand: 'SLNA Journal', thing: 'issue', loading: 'Opening the journal…', empty: 'The first issue of the SLNA Journal is on its way. Please check back soon.' },
    newsletter: { brand: 'SLNA Newsletter', thing: 'issue', loading: 'Opening the newsletter…', empty: 'Newsletters will appear here as they are published. Please check back soon.' },
    annual_report: { brand: 'Annual Report', thing: 'report', empty: 'Annual reports will be listed here as they are published.' },
    research: { brand: 'Research', thing: 'paper', empty: 'Published papers will be listed here as they complete peer review.' }
  };
  var names = NAMES[TYPE] || NAMES.research;

  // ---------- helpers ----------

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtDate(value) {
    if (!value) return '';
    var d = new Date(String(value).slice(0, 10) + 'T00:00:00');
    return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function yearOf(p) { return String(p.publishedOn || '').slice(0, 4); }

  function fmtSize(bytes) {
    if (!bytes) return '';
    return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function media(url) {
    if (!url) return '';
    return url.indexOf('/uploads/') === 0 ? ORIGIN + url : url;
  }

  function fileUrl(p, download) {
    return p.fileUrl ? API + p.fileUrl + (download ? '?download=1' : '') : '';
  }

  function issueLine(p) {
    return [p.issueLabel, fmtDate(p.publishedOn)].filter(Boolean).join(' · ');
  }

  function message(text, isError) {
    root.innerHTML = '<div class="archive-placeholder' + (isError ? ' pub-error' : '') + '"><strong>' +
      (isError ? 'Could not load' : 'Coming soon') + '</strong>' + esc(text) + '</div>';
  }

  function coverHtml(p, label) {
    return p.coverUrl
      ? '<img src="' + esc(media(p.coverUrl)) + '" alt="" loading="lazy">'
      : '<span class="pub-cover-text"><small>' + esc(names.brand) + '</small><b>' + esc(label || p.issueLabel || yearOf(p)) + '</b></span>';
  }

  // ---------- guidelines (Research Publications page) ----------
  // <div id="publications-guidelines"> lists the downloadable guidelines
  // (abstract submission guidelines, templates) added in the admin page.
  // Hidden when there are none, so the page's own text stands alone.
  var guidelinesBox = document.getElementById('publications-guidelines');
  if (guidelinesBox) {
    fetch(API + '/publications?type=guideline')
      .then(function (r) { return r.ok ? r.json() : { publications: [] }; })
      .then(function (data) {
        var docs = data.publications || [];
        if (!docs.length) return;
        // One "submission pack" per guideline: a row per file (the guideline
        // PDF, then its Word template and declaration form when attached) and
        // one "Download all" ZIP.
        var ROWS = [
          { kind: 'template', name: 'Abstract template', note: 'Write your abstract in this file' },
          { kind: 'declaration', name: 'Declaration form', note: 'Complete, sign and send with your abstract' }
        ];
        function fileRow(icon, name, note, size, actions) {
          return '<li class="pub-pack-file">' +
            '<span class="pub-pack-icon pub-pack-icon-' + icon.toLowerCase() + '" aria-hidden="true">' + icon + '</span>' +
            '<span class="pub-pack-name"><strong>' + esc(name) + '</strong><span>' + esc([note, size].filter(Boolean).join(' · ')) + '</span></span>' +
            '<span class="pub-pack-actions">' + actions + '</span></li>';
        }
        guidelinesBox.innerHTML = docs.map(function (g) {
          var files = [fileRow('PDF', 'Guidelines', 'Read these first', fmtSize(g.pdfSize),
            '<a class="btn btn-outline btn-sm" href="' + esc(fileUrl(g)) + '" target="_blank" rel="noopener">View</a>' +
            '<a class="btn btn-primary btn-sm" href="' + esc(fileUrl(g, true)) + '" aria-label="Download the guidelines (PDF)">Download</a>')];
          ROWS.forEach(function (r) {
            var a = g.attachments && g.attachments[r.kind];
            if (!a) return;
            files.push(fileRow('DOC', r.name, r.note, fmtSize(a.size),
              '<a class="btn btn-primary btn-sm" href="' + esc(API + a.url) + '" aria-label="Download the ' + esc(r.name.toLowerCase()) + ' (Word)">Download</a>'));
          });
          return '<section class="pub-pack" aria-label="' + esc(g.title) + '">' +
            '<div class="pub-pack-head">' +
              '<div><p class="pub-eyebrow">Submission pack</p><h4>' + esc(g.title) + '</h4>' +
                '<p class="pub-meta">' + esc([g.issueLabel, 'Issued ' + fmtDate(g.publishedOn)].filter(Boolean).join(' · ')) + '</p></div>' +
              (g.packUrl ? '<a class="btn btn-primary pub-pack-all" href="' + esc(API + g.packUrl) + '">Download all (ZIP)</a>' : '') +
            '</div>' +
            (g.description ? '<p class="pub-pack-desc">' + esc(g.description) + '</p>' : '') +
            '<ul class="pub-pack-files">' + files.join('') + '</ul>' +
          '</section>';
        }).join('');
        guidelinesBox.hidden = false;
      })
      .catch(function () { /* the page's own guidance text still shows */ });
  }

  // ---------- load ----------

  root.innerHTML = '<div class="pub-skeleton" aria-hidden="true"></div>';

  fetch(API + '/publications?type=' + encodeURIComponent(TYPE))
    .then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    })
    .then(function (data) {
      var items = data.publications || [];
      if (!items.length) return message(names.empty);
      if (TYPE === 'journal' || TYPE === 'newsletter') return renderReader(items);
      if (TYPE === 'annual_report') return renderReports(items);
      return renderResearch(items);
    })
    .catch(function () {
      message('The ' + names.thing + 's could not be loaded right now. Please try again later.', true);
    });

  // ======================================================================
  // Annual reports: cards, newest first
  // ======================================================================

  function renderReports(items) {
    root.innerHTML = '<div class="pub-report-grid">' + items.map(function (p) {
      var size = fmtSize(p.pdfSize);
      return '<article class="pub-report">' +
        '<a class="pub-report-cover" href="' + esc(fileUrl(p)) + '" target="_blank" rel="noopener" aria-hidden="true" tabindex="-1">' +
          coverHtml(p, 'Annual Report ' + (p.issueLabel || yearOf(p))) + '</a>' +
        '<div class="pub-report-body">' +
          '<p class="pub-eyebrow">' + esc(p.issueLabel ? 'Report year ' + p.issueLabel : yearOf(p)) + '</p>' +
          '<h4>' + esc(p.title) + '</h4>' +
          '<p class="pub-meta">Published ' + esc(fmtDate(p.publishedOn)) + (size ? ' · PDF, ' + esc(size) : '') + '</p>' +
          (p.description ? '<p class="pub-summary">' + esc(p.description) + '</p>' : '') +
          '<div class="pub-actions">' +
            '<a class="btn btn-primary btn-sm" href="' + esc(fileUrl(p)) + '" target="_blank" rel="noopener">Read online</a>' +
            '<a class="btn btn-outline btn-sm" href="' + esc(fileUrl(p, true)) + '">Download PDF</a>' +
          '</div>' +
        '</div>' +
      '</article>';
    }).join('') + '</div>';
  }

  // ======================================================================
  // Research papers: search + filters
  // ======================================================================

  function renderResearch(items) {
    var types = Array.from(new Set(items.map(function (p) { return p.researchType; }).filter(Boolean))).sort();
    var years = Array.from(new Set(items.map(yearOf))).sort().reverse();

    root.innerHTML =
      '<div class="pub-toolbar">' +
        '<div class="form-group pub-search"><label for="pub-search">Search</label>' +
          '<input type="search" id="pub-search" placeholder="Title, author or keyword"></div>' +
        '<div class="form-group"><label for="pub-type">Type</label><select id="pub-type"><option value="">All types</option>' +
          types.map(function (t) { return '<option>' + esc(t) + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label for="pub-year">Year</label><select id="pub-year"><option value="">All years</option>' +
          years.map(function (y) { return '<option>' + esc(y) + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label for="pub-source">Source</label><select id="pub-source">' +
          '<option value="">All sources</option><option value="slna">Published by SLNA</option><option value="elsewhere">Published elsewhere</option>' +
        '</select></div>' +
      '</div>' +
      '<p class="pub-count" id="pub-count" aria-live="polite"></p>' +
      '<div class="pub-papers" id="pub-papers"></div>';

    var search = document.getElementById('pub-search');
    var typeSel = document.getElementById('pub-type');
    var yearSel = document.getElementById('pub-year');
    var sourceSel = document.getElementById('pub-source');
    // "slna" for research submitted to SLNA, "elsewhere" for papers first published in other journals.
    var sourceOf = function (p) { return p.rightsBasis && p.rightsBasis !== 'slna_original' ? 'elsewhere' : 'slna'; };

    function paperHtml(p) {
      var keywords = String(p.keywords || '').split(',').map(function (k) { return k.trim(); }).filter(Boolean);
      var meta = [p.researchType, yearOf(p), p.publishedIn].filter(Boolean).map(esc).join(' · ');
      var actions = [];
      if (p.hasPdf) {
        actions.push('<a class="btn btn-primary btn-sm" href="' + esc(fileUrl(p)) + '" target="_blank" rel="noopener">Read PDF</a>');
        actions.push('<a class="btn btn-outline btn-sm" href="' + esc(fileUrl(p, true)) + '">Download' + (p.pdfSize ? ' (' + esc(fmtSize(p.pdfSize)) + ')' : '') + '</a>');
      }
      if (p.externalUrl) {
        actions.push('<a class="btn btn-outline btn-sm" href="' + esc(p.externalUrl) + '" target="_blank" rel="noopener">' +
          (p.rightsBasis && p.rightsBasis !== 'slna_original' ? 'Read the original' : (/doi\.org/i.test(p.externalUrl) ? 'View DOI' : 'View online')) + ' &#8599;</a>');
      }
      // Where the paper comes from (papers published elsewhere stay credited to their publisher).
      var RIGHTS_NOTE = {
        slna_original: 'Published by SLNA',
        open_access: 'Open access' + (p.publishedIn ? ' · first published in ' + p.publishedIn : ''),
        permission: 'Shared with the publisher’s permission' + (p.publishedIn ? ' · first published in ' + p.publishedIn : ''),
        link_only: 'Published in ' + (p.publishedIn || 'another journal') + ' · read it at the publisher’s site'
      };
      var rights = RIGHTS_NOTE[p.rightsBasis];
      return '<article class="pub-paper">' +
        '<p class="pub-eyebrow">' + meta + '</p>' +
        '<h4>' + esc(p.title) + '</h4>' +
        '<p class="pub-authors">' + esc(p.authors || '') + '</p>' +
        (rights ? '<p class="pub-rights pub-rights-' + esc(p.rightsBasis) + '">' + esc(rights) + '</p>' : '') +
        (p.description ? '<details class="pub-abstract"><summary>' + (p.rightsBasis === 'link_only' ? 'Summary' : 'Abstract') + '</summary><p>' + esc(p.description) + '</p></details>' : '') +
        (keywords.length ? '<p class="pub-keywords"><span class="sr-only">Keywords: </span>' + keywords.map(function (k) {
          return '<button type="button" class="pub-keyword" data-keyword="' + esc(k) + '">' + esc(k) + '</button>';
        }).join('') + '</p>' : '') +
        (actions.length ? '<div class="pub-actions">' + actions.join('') + '</div>' : '') +
      '</article>';
    }

    function apply() {
      var q = search.value.trim().toLowerCase();
      var t = typeSel.value;
      var y = yearSel.value;
      var src = sourceSel.value;
      var shown = items.filter(function (p) {
        if (t && p.researchType !== t) return false;
        if (y && yearOf(p) !== y) return false;
        if (src && sourceOf(p) !== src) return false;
        if (!q) return true;
        return [p.title, p.authors, p.keywords, p.description, p.publishedIn].join(' ').toLowerCase().indexOf(q) !== -1;
      });
      document.getElementById('pub-count').textContent = shown.length === items.length
        ? items.length + ' paper' + (items.length === 1 ? '' : 's')
        : 'Showing ' + shown.length + ' of ' + items.length + ' papers';
      document.getElementById('pub-papers').innerHTML = shown.length
        ? shown.map(paperHtml).join('')
        : '<div class="archive-placeholder"><strong>No papers match</strong>Try a different search or clear the filters.</div>';
    }

    search.addEventListener('input', apply);
    typeSel.addEventListener('change', apply);
    yearSel.addEventListener('change', apply);
    sourceSel.addEventListener('change', apply);
    // A keyword chip searches for that keyword.
    document.getElementById('pub-papers').addEventListener('click', function (e) {
      var chip = e.target.closest('[data-keyword]');
      if (!chip) return;
      search.value = chip.getAttribute('data-keyword');
      apply();
      search.focus();
    });
    apply();
  }

  // ======================================================================
  // Journal / newsletter: page-turning reader + all issues
  // ======================================================================

  function renderReader(items) {
    root.innerHTML =
      '<div class="pub-reader" id="pr-reader">' +
        '<div class="pr-head">' +
          '<div><p class="pr-issue" id="pr-issue"></p><h2 id="pr-title"></h2></div>' +
          '<div class="pr-actions">' +
            '<button type="button" class="btn btn-sm pr-btn" id="pr-zoom" disabled>Zoom in to read</button>' +
            '<a class="btn btn-sm pr-btn-light" id="pr-pdf" target="_blank" rel="noopener">Open PDF</a>' +
            '<a class="btn btn-sm pr-btn-light" id="pr-download">Download</a>' +
            '<button type="button" class="btn btn-sm pr-btn" id="pr-full">Full screen</button>' +
          '</div>' +
        '</div>' +
        '<div class="pr-stage" id="pr-stage">' +
          '<div class="pr-loading" id="pr-loading" role="status">' +
            '<div class="pr-loading-bar"><span id="pr-progress"></span></div><p id="pr-loading-text">' + esc(names.loading) + '</p>' +
          '</div>' +
          '<button type="button" class="pr-nav pr-prev" id="pr-prev" aria-label="Previous page" disabled>&#8249;</button>' +
          '<div class="pr-book" id="pr-book"></div>' +
          '<button type="button" class="pr-nav pr-next" id="pr-next" aria-label="Next page" disabled>&#8250;</button>' +
        '</div>' +
        '<div class="pr-foot">' +
          '<input type="range" id="pr-slider" min="1" max="1" value="1" aria-label="Go to page" disabled>' +
          '<span class="pr-counter" id="pr-counter" aria-live="polite"></span>' +
        '</div>' +
        '<div class="pr-zoom" id="pr-zoom-view" role="dialog" aria-modal="true" aria-label="Zoomed page" hidden>' +
          '<div class="pr-zoom-bar">' +
            '<span class="pr-zoom-page" id="pr-zoom-page" aria-live="polite"></span>' +
            '<div class="pr-zoom-controls">' +
              '<button type="button" class="pr-zoom-btn" id="pr-zoom-out" aria-label="Zoom out">&minus;</button>' +
              '<span class="pr-zoom-level" id="pr-zoom-level"></span>' +
              '<button type="button" class="pr-zoom-btn" id="pr-zoom-in" aria-label="Zoom in">+</button>' +
              '<button type="button" class="btn btn-sm pr-btn-light" id="pr-zoom-fit">Fit width</button>' +
            '</div>' +
            '<button type="button" class="btn btn-sm pr-btn" id="pr-zoom-close">Close</button>' +
          '</div>' +
          '<div class="pr-zoom-scroll" id="pr-zoom-scroll" tabindex="0"><canvas id="pr-zoom-canvas"></canvas></div>' +
          '<button type="button" class="pr-nav pr-zoom-nav pr-zoom-prev" id="pr-zoom-prev" aria-label="Previous page">&#8249;</button>' +
          '<button type="button" class="pr-nav pr-zoom-nav pr-zoom-next" id="pr-zoom-next" aria-label="Next page">&#8250;</button>' +
        '</div>' +
      '</div>' +
      '<p class="pr-desc" id="pr-desc" hidden></p>' +
      '<p class="pr-hint">Tip: use the arrow keys, swipe, or click a page corner to turn pages. Double-click a page or use &ldquo;Zoom in to read&rdquo; to enlarge it.</p>' +
      '<div class="pr-archive" id="pr-archive" hidden>' +
        '<h3>All ' + (TYPE === 'journal' ? 'Journal' : 'Newsletter') + ' Issues</h3>' +
        '<p class="pr-archive-note">Choose an issue to open it in the reader above.</p>' +
        '<div class="pr-years" id="pr-years" role="group" aria-label="Year" hidden></div>' +
        '<div class="pr-issue-grid" id="pr-issue-grid"></div>' +
      '</div>';

    var $ = function (id) { return document.getElementById(id); };
    var reader = $('pr-reader');
    var stage = $('pr-stage');
    var slider = $('pr-slider');
    var counter = $('pr-counter');

    var current = null;
    var flip = null;
    var pages = []; // object URLs of the rendered pages of the open issue
    var pdfDoc = null; // the open PDF, kept for sharp zoomed pages
    var ratio = 1.414; // page height / width
    var loadToken = 0;

    if (window.pdfjsLib) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    function setLoading(text, fraction) {
      $('pr-loading').hidden = false;
      $('pr-loading-text').textContent = text;
      $('pr-progress').style.width = Math.round((fraction || 0) * 100) + '%';
    }

    function showFallback(p, text) {
      $('pr-loading').hidden = false;
      $('pr-progress').style.width = '0';
      $('pr-loading-text').innerHTML = esc(text) + ' <a href="' + esc(fileUrl(p)) + '" target="_blank" rel="noopener">Open the PDF instead</a>.';
    }

    // "Page 1 of 14", or "Pages 2–3 of 14" when a spread is showing.
    function updateCounter() {
      if (!flip) return;
      var i = flip.getCurrentPageIndex();
      var spread = flip.getOrientation() === 'landscape' && i > 0 && i < pages.length - 1;
      counter.textContent = spread ? 'Pages ' + (i + 1) + '–' + (i + 2) + ' of ' + pages.length : 'Page ' + (i + 1) + ' of ' + pages.length;
      slider.value = i + 1;
      $('pr-prev').disabled = i === 0;
      $('pr-next').disabled = i >= pages.length - (spread ? 2 : 1);
    }

    // Each page as a JPEG, wide enough for sharp text when the book fills the screen.
    async function renderPages(pdf, token) {
      var urls = [];
      var targetWidth = Math.min(1600, Math.round(800 * Math.max(1, window.devicePixelRatio || 1)));
      for (var n = 1; n <= pdf.numPages; n += 1) {
        if (token !== loadToken) return null;
        setLoading('Preparing page ' + n + ' of ' + pdf.numPages + '…', (n - 1) / pdf.numPages);
        var page = await pdf.getPage(n);
        var natural = page.getViewport({ scale: 1 });
        if (n === 1) ratio = natural.height / natural.width;
        var viewport = page.getViewport({ scale: targetWidth / natural.width });
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        // "print" renders straight through, so pages keep preparing in a background tab.
        await page.render({ canvasContext: ctx, viewport: viewport, intent: 'print' }).promise;
        var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.88); });
        urls.push(URL.createObjectURL(blob));
        page.cleanup();
      }
      return urls;
    }

    // (Re)builds the book at the given page, as big as the window allows.
    function buildBook(startPage) {
      if (flip) { flip.destroy(); flip = null; }
      var old = $('pr-book');
      if (old) old.remove();
      var book = document.createElement('div');
      book.className = 'pr-book';
      book.id = 'pr-book';
      pages.forEach(function (src, i) {
        var page = document.createElement('div');
        page.className = 'pr-page';
        page.setAttribute('data-index', i);
        // The front and back covers turn stiffly, like card.
        if (i === 0 || i === pages.length - 1) page.setAttribute('data-density', 'hard');
        page.innerHTML = '<img src="' + src + '" alt="Page ' + (i + 1) + '" draggable="false">';
        book.appendChild(page);
      });
      stage.insertBefore(book, $('pr-next'));

      // Height left for the pages: the window minus the reader's own header and
      // footer (and, outside full screen, the site's sticky header).
      var fullscreen = Boolean(document.fullscreenElement);
      var px = function (v) { return parseFloat(v) || 0; };
      var rs = getComputedStyle(reader);
      var ss = getComputedStyle(stage);
      var used = px(rs.paddingTop) + px(rs.paddingBottom) + px(ss.paddingTop) + px(ss.paddingBottom);
      Array.prototype.forEach.call(reader.children, function (el) {
        if (el === stage || el.hidden || getComputedStyle(el).position === 'fixed') return;
        var s = getComputedStyle(el);
        used += el.offsetHeight + px(s.marginTop) + px(s.marginBottom);
      });
      if (!fullscreen) {
        var header = document.querySelector('#site-header header, #site-header .site-header, header');
        used += (header && getComputedStyle(header).position === 'sticky' ? header.offsetHeight : 0) + 24;
      }
      var maxHeight = Math.max(320, Math.floor(window.innerHeight - used));
      var maxWidth = Math.round(maxHeight / ratio);
      flip = new St.PageFlip(book, {
        width: 500, height: Math.round(500 * ratio), size: 'stretch',
        minWidth: 220, maxWidth: maxWidth, minHeight: Math.round(220 * ratio), maxHeight: maxHeight,
        showCover: true, usePortrait: true, mobileScrollSupport: false, autoSize: true,
        // A click only turns the page at its corners, so a double-click can zoom.
        disableFlipByClick: true,
        maxShadowOpacity: 0.4, flippingTime: reducedMotion ? 250 : 800, startPage: startPage || 0
      });
      flip.loadFromHTML(book.querySelectorAll('.pr-page'));
      flip.on('flip', updateCounter);
      flip.on('changeOrientation', updateCounter);
      slider.max = pages.length;
      slider.disabled = false;
      $('pr-zoom').disabled = false;
      updateCounter();
    }

    async function openIssue(p, scroll) {
      current = p;
      var token = ++loadToken;
      $('pr-title').textContent = p.title;
      $('pr-title').title = p.title; // the full title when it's cut short on one line
      // The page's heading above the reader ("Latest Issue") says "Past Issue" for older ones.
      var heading = root.previousElementSibling;
      if (heading && heading.tagName === 'H3') {
        if (!heading.getAttribute('data-latest')) heading.setAttribute('data-latest', heading.textContent);
        heading.textContent = p === items[0] ? heading.getAttribute('data-latest') : 'Past Issue';
      }
      $('pr-issue').textContent = issueLine(p);
      $('pr-desc').textContent = p.description || '';
      $('pr-desc').hidden = !p.description;
      $('pr-pdf').href = fileUrl(p);
      $('pr-download').href = fileUrl(p, true);
      document.querySelectorAll('[data-issue]').forEach(function (c) {
        c.setAttribute('aria-current', String(Number(c.getAttribute('data-issue')) === p.id));
      });
      if (scroll) reader.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });

      if (flip) { flip.destroy(); flip = null; }
      if ($('pr-book')) $('pr-book').innerHTML = '';
      pages.forEach(function (u) { URL.revokeObjectURL(u); });
      pages = [];
      slider.disabled = true;
      $('pr-zoom').disabled = true;
      closeZoom();
      if (pdfDoc) { pdfDoc.destroy(); pdfDoc = null; }
      counter.textContent = '';
      $('pr-prev').disabled = true;
      $('pr-next').disabled = true;

      if (!window.pdfjsLib || !window.St) return showFallback(p, 'The page-turning reader could not load.');
      try {
        setLoading(names.loading, 0);
        var pdf = await pdfjsLib.getDocument({ url: fileUrl(p) }).promise;
        var urls = await renderPages(pdf, token);
        if (!urls || token !== loadToken) { pdf.destroy(); return; }
        pdfDoc = pdf;
        pages = urls;
        $('pr-loading').hidden = true;
        buildBook(0);
      } catch (err) {
        if (token === loadToken) showFallback(p, 'This ' + names.thing + ' could not be shown here.');
      }
    }

    // ---------- controls ----------

    $('pr-prev').addEventListener('click', function () { if (flip) flip.flipPrev(); });
    $('pr-next').addEventListener('click', function () { if (flip) flip.flipNext(); });
    slider.addEventListener('input', function () { if (flip) flip.turnToPage(Number(slider.value) - 1); updateCounter(); });
    document.addEventListener('keydown', function (e) {
      if (!zoomView.hidden) {
        var wide = zoomScroll.scrollWidth > zoomScroll.clientWidth;
        if (e.key === 'Escape') { e.preventDefault(); closeZoom(); }
        if (e.key === 'ArrowLeft' && !wide) { e.preventDefault(); zoomTurn(-1); }
        if (e.key === 'ArrowRight' && !wide) { e.preventDefault(); zoomTurn(1); }
        if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(zoomIndex + 1); }
        if (e.key === '-') { e.preventDefault(); setZoom(zoomIndex - 1); }
        return;
      }
      if (!flip || e.target.closest('input, textarea, select')) return;
      var rect = reader.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) return; // only while the reader is on screen
      if (e.key === 'ArrowLeft') { e.preventDefault(); flip.flipPrev(); }
      if (e.key === 'ArrowRight') { e.preventDefault(); flip.flipNext(); }
    });

    var fullButton = $('pr-full');
    if (!document.fullscreenEnabled) fullButton.hidden = true;
    fullButton.addEventListener('click', function () {
      if (document.fullscreenElement) document.exitFullscreen();
      else reader.requestFullscreen().catch(function () {});
    });
    // The book is sized when it's built: rebuild it (same page) for the new screen size.
    document.addEventListener('fullscreenchange', function () {
      fullButton.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
      if (flip && pages.length) setTimeout(function () { buildBook(flip.getCurrentPageIndex()); }, 120);
    });

    // ---------- zoom ----------

    var zoomView = $('pr-zoom-view');
    var zoomScroll = $('pr-zoom-scroll');
    var zoomCanvas = $('pr-zoom-canvas');
    var ZOOMS = [1, 1.5, 2, 2.5, 3]; // times the "fit width" size
    var zoomIndex = 0;
    var zoomPage = 0;
    var zoomToken = 0;
    var zoomOpener = null;

    function fitWidth() {
      return Math.max(260, Math.min(zoomScroll.clientWidth - (window.innerWidth <= 640 ? 16 : 112), 1000));
    }

    async function drawZoom(keepCentre) {
      if (!pdfDoc) return;
      var token = ++zoomToken;
      var zoom = ZOOMS[zoomIndex];
      $('pr-zoom-page').textContent = 'Page ' + (zoomPage + 1) + ' of ' + pages.length;
      $('pr-zoom-level').textContent = Math.round(zoom * 100) + '%';
      $('pr-zoom-out').disabled = zoomIndex === 0;
      $('pr-zoom-in').disabled = zoomIndex === ZOOMS.length - 1;
      $('pr-zoom-prev').disabled = zoomPage === 0;
      $('pr-zoom-next').disabled = zoomPage >= pages.length - 1;

      var fx = keepCentre && zoomScroll.scrollWidth ? (zoomScroll.scrollLeft + zoomScroll.clientWidth / 2) / zoomScroll.scrollWidth : 0.5;
      var fy = keepCentre && zoomScroll.scrollHeight ? (zoomScroll.scrollTop + zoomScroll.clientHeight / 2) / zoomScroll.scrollHeight : 0;

      var page = await pdfDoc.getPage(zoomPage + 1);
      if (token !== zoomToken) return;
      var natural = page.getViewport({ scale: 1 });
      var cssWidth = Math.round(fitWidth() * zoom);
      var cssHeight = Math.round(cssWidth * natural.height / natural.width);
      var density = Math.min(window.devicePixelRatio || 1, Math.sqrt(16e6 / (cssWidth * cssHeight)));
      var viewport = page.getViewport({ scale: (cssWidth * density) / natural.width });
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: viewport, intent: 'print' }).promise;
      page.cleanup();
      if (token !== zoomToken) return;

      zoomCanvas.width = canvas.width;
      zoomCanvas.height = canvas.height;
      zoomCanvas.getContext('2d').drawImage(canvas, 0, 0);
      zoomCanvas.style.width = cssWidth + 'px';
      zoomCanvas.style.height = cssHeight + 'px';
      zoomCanvas.setAttribute('aria-label', 'Page ' + (zoomPage + 1));
      if (keepCentre) {
        zoomScroll.scrollLeft = fx * zoomScroll.scrollWidth - zoomScroll.clientWidth / 2;
        zoomScroll.scrollTop = fy * zoomScroll.scrollHeight - zoomScroll.clientHeight / 2;
      } else {
        zoomScroll.scrollTop = 0;
        zoomScroll.scrollLeft = (zoomScroll.scrollWidth - zoomScroll.clientWidth) / 2;
      }
    }

    function openZoom(index) {
      if (!pdfDoc || !pages.length) return;
      zoomOpener = document.activeElement;
      zoomPage = Math.max(0, Math.min(index, pages.length - 1));
      zoomView.hidden = false;
      document.documentElement.style.overflow = 'hidden';
      zoomScroll.focus();
      drawZoom(false);
    }

    function closeZoom() {
      if (zoomView.hidden) return;
      zoomView.hidden = true;
      zoomToken += 1;
      document.documentElement.style.overflow = '';
      if (flip && flip.getCurrentPageIndex() !== zoomPage) flip.turnToPage(zoomPage);
      updateCounter();
      if (zoomOpener && zoomOpener.focus) zoomOpener.focus();
    }

    function setZoom(next) {
      var i = Math.max(0, Math.min(next, ZOOMS.length - 1));
      if (i === zoomIndex) return;
      zoomIndex = i;
      drawZoom(true);
    }

    function zoomTurn(step) {
      var next = zoomPage + step;
      if (next < 0 || next >= pages.length) return;
      zoomPage = next;
      drawZoom(false);
    }

    $('pr-zoom').addEventListener('click', function () { if (flip) openZoom(flip.getCurrentPageIndex()); });
    stage.addEventListener('dblclick', function (e) {
      var page = e.target.closest('.pr-page');
      if (page) openZoom(Number(page.getAttribute('data-index')));
    });
    $('pr-zoom-close').addEventListener('click', closeZoom);
    $('pr-zoom-in').addEventListener('click', function () { setZoom(zoomIndex + 1); });
    $('pr-zoom-out').addEventListener('click', function () { setZoom(zoomIndex - 1); });
    $('pr-zoom-fit').addEventListener('click', function () { zoomIndex = 0; drawZoom(false); });
    $('pr-zoom-prev').addEventListener('click', function () { zoomTurn(-1); });
    $('pr-zoom-next').addEventListener('click', function () { zoomTurn(1); });

    // Ctrl + mouse wheel (or a trackpad pinch) zooms the page, not the website.
    zoomScroll.addEventListener('wheel', function (e) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom(zoomIndex + (e.deltaY < 0 ? 1 : -1));
    }, { passive: false });

    // Drag with the mouse to move around a zoomed page.
    var drag = null;
    zoomScroll.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, left: zoomScroll.scrollLeft, top: zoomScroll.scrollTop };
      zoomScroll.classList.add('dragging');
      zoomScroll.setPointerCapture(e.pointerId);
    });
    zoomScroll.addEventListener('pointermove', function (e) {
      if (!drag) return;
      zoomScroll.scrollLeft = drag.left - (e.clientX - drag.x);
      zoomScroll.scrollTop = drag.top - (e.clientY - drag.y);
    });
    function endDrag() { drag = null; zoomScroll.classList.remove('dragging'); }
    zoomScroll.addEventListener('pointerup', endDrag);
    zoomScroll.addEventListener('pointercancel', endDrag);

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (!zoomView.hidden) drawZoom(true);
        else if (flip && pages.length && !document.fullscreenElement) buildBook(flip.getCurrentPageIndex());
      }, 250);
    });

    // ---------- all issues ----------

    // Grouped by year once issues span more than one year (as on SLMA's
    // newsletter page), so a monthly newsletter stays easy to browse after
    // years of issues: one row of year buttons, newest first, and that
    // year's covers.
    var years = Array.from(new Set(items.map(yearOf))).sort().reverse();
    var shownYear = null;

    function renderYear(year) {
      shownYear = year;
      var list = years.length > 1 ? items.filter(function (p) { return yearOf(p) === year; }) : items;
      $('pr-issue-grid').innerHTML = list.map(function (p) {
        return '<button type="button" class="pr-issue-card" data-issue="' + p.id + '" aria-current="' + String(current === p) + '">' +
          '<span class="pr-issue-cover">' + coverHtml(p) + '</span>' +
          '<span class="pr-issue-meta"><b>' + esc(p.title) + '</b><span>' + esc(issueLine(p)) + '</span>' +
          '<em class="pr-issue-now">Reading now</em></span></button>';
      }).join('');
      document.querySelectorAll('[data-year]').forEach(function (b) {
        var on = b.getAttribute('data-year') === year;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    }

    if (items.length > 1) {
      $('pr-archive').hidden = false;
      if (years.length > 1) {
        $('pr-years').hidden = false;
        $('pr-years').innerHTML = years.map(function (y) {
          var n = items.filter(function (p) { return yearOf(p) === y; }).length;
          return '<button type="button" class="pr-year-btn" data-year="' + esc(y) + '" aria-pressed="false">' + esc(y) +
            ' <span class="pr-year-count">' + n + '</span></button>';
        }).join('');
        $('pr-years').addEventListener('click', function (e) {
          var b = e.target.closest('[data-year]');
          if (b) renderYear(b.getAttribute('data-year'));
        });
      }
      $('pr-issue-grid').addEventListener('click', function (e) {
        var card = e.target.closest('[data-issue]');
        if (!card) return;
        var p = items.find(function (x) { return x.id === Number(card.getAttribute('data-issue')); });
        if (!p || p === current) return;
        history.replaceState(null, '', '?issue=' + p.id);
        openIssue(p, true);
      });
    }

    var wanted = Number(new URLSearchParams(window.location.search).get('issue'));
    var first = items.find(function (p) { return p.id === wanted; }) || items[0];
    current = first;
    if (items.length > 1) renderYear(yearOf(first)); // the year of the issue being read
    openIssue(first, false);
  }
})();
