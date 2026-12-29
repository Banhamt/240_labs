/* The lab page. A lab's index.html holds only  <div id="app" data-lab="240-lab1" data-root="../../">  and the
   script tags; everything on screen is built here from the lab's json file (labs/<id>.json).
   R itself is in engine.js (webR) and lab.R; saving and sending in sync.js. */
(function () {
  'use strict';
  var app = document.getElementById('app'), ROOT = app.getAttribute('data-root') || '', LAB_ID = app.getAttribute('data-lab');
  var V = app.getAttribute('data-v') || '1';
  var E = window.LabEngine;
  var lab, hints, vars, config, store, eng, editor;
  var rState = 'loading', rStarted = Date.now(), rSeconds = 0, rError = '';
  var steps = [], cur = 0, view = 'signin';
  var queued = false, running = false, runToken = 0, slowTimer = 0;
  var answers = {};        // step id -> { answers, hints } from R, this visit
  var lastOut = {};        // step id -> the output shown by the last run, this visit
  var room = '';
  try { room = (new URLSearchParams(location.search).get('room') || '').replace(/[^\w-]/g, '').slice(0, 20); } catch (e) {}

  // ---------- small helpers ----------
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (c) { if (c != null) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  // `code` and **bold** in the lab's text; everything else is plain text (never HTML)
  function rich(text, tag) {
    var out = el(tag || 'span');
    String(text || '').split(/(`[^`]+`|\*\*[^*]+\*\*)/).forEach(function (part) {
      if (/^`[^`]+`$/.test(part)) out.appendChild(el('code', { text: part.slice(1, -1) }));
      else if (/^\*\*[^*]+\*\*$/.test(part)) out.appendChild(el('b', { text: part.slice(2, -2) }));
      else if (part) out.appendChild(document.createTextNode(part));
    });
    return out;
  }
  function $(id) { return document.getElementById(id); }
  function fetchJson(path) { return fetch(ROOT + path + '?v=' + V, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(path + ': ' + r.status); return r.json(); }); }
  function clock(t) { var d = new Date(t); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  // the same shuffle every time for one student and one question
  function shuffled(n, seed) {
    var h = 2166136261, i, a = [];
    for (i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    for (i = 0; i < n; i++) a.push(i);
    for (i = n - 1; i > 0; i--) { h = (Math.imul(h, 1664525) + 1013904223) >>> 0; var j = h % (i + 1), t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function isFinding(s) { return s.type === 'finding'; }
  function stepDone(s) {
    if (!isFinding(s)) return !!store.step(s.id).done;
    var f = store.finding(s.id);
    return (f.pts || []).filter(Boolean).length === 3 && String(f.writing || '').trim().length > 0;
  }
  function stepStarted(s) {
    if (!isFinding(s)) { var st = store.step(s.id); return !!(st.ok || st.tries); }
    var f = store.finding(s.id); return !!(f.code || f.writing);
  }
  function score() {
    var guided = 0, page = 0, tim = 0, graded = 0, findings = 0;
    steps.forEach(function (s) {
      if (!isFinding(s)) { if (store.step(s.id).done) guided++; return; }
      var f = store.finding(s.id); findings++;
      page += (f.pts || []).filter(Boolean).length;
      if (f.tim != null) { tim += Number(f.tim) || 0; graded++; }
    });
    return { now: guided + page + tim, of: steps.length - findings + findings * 5, writing: findings * 2, graded: graded, findings: findings };
  }

  // ---------- start ----------
  Promise.all([fetchJson('labs/' + LAB_ID + '.json'), fetchJson('labs/hints.json'), fetchJson('app/config.json').catch(function () { return {}; })])
    .then(function (a) {
      lab = a[0]; hints = a[1].hints; config = a[2] || {};
      steps = E.steps(lab);
      store = window.LabStore.open({ lab: lab, api: config.api || '', room: room, onStatus: drawStatus, onMerge: function () { if (view === 'lab') draw(); } });
      document.title = lab.course_title + ' \u00b7 ' + lab.title;
      if (store.id()) enterLab(); else draw();
      startR();
      return fetchJson('data/' + lab.data.variables).then(function (v) { vars = v.variables; });
    })
    .catch(function (e) {
      app.textContent = '';
      app.appendChild(el('div', { class: 'wrap' }, el('div', { class: 'card bad', text: 'This lab could not load (' + e.message + '). Check your connection and reload the page.' })));
    });

  function startR() {
    rState = 'loading'; rStarted = Date.now(); rError = '';
    drawR();
    var tick = setInterval(function () { if (rState === 'loading') drawR(); else clearInterval(tick); }, 1000);
    var base = config.webr || 'https://webr.r-wasm.org/v0.6.1/';
    var go = eng ? eng.restart() : Promise.all([
      import(base + 'webr.mjs'),
      fetch(ROOT + 'app/lab.R?v=' + V, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('lab.R'); return r.text(); }),
      fetch(ROOT + 'data/' + lab.data.file + '?v=' + V).then(function (r) { if (!r.ok) throw new Error('the survey file'); return r.arrayBuffer(); })
    ]).then(function (a) {
      eng = E.create({ mod: a[0], baseUrl: base, labR: a[1], csv: new Uint8Array(a[2]), lab: lab });
      return eng.start();
    });
    var token = ++runToken;
    go.then(function () {
      if (token !== runToken) return;
      rState = 'ready'; rSeconds = Math.round((Date.now() - rStarted) / 100) / 10;
      drawR();
      if (queued) { queued = false; run(); }
    }, function (e) {
      if (token !== runToken) return;
      rState = 'failed'; rError = String((e && e.message) || e); eng = null; queued = false;
      try { console.error('R did not load:', e); } catch (x) {}
      drawR();
    });
  }
  function restartR() {
    running = false; clearTimeout(slowTimer); queued = false;
    if (editor) keepCode();
    startR();
    note('', '');
  }

  function enterLab() {
    view = 'lab';
    var i = steps.findIndex(function (s) { return s.id === store.state.cur; });
    cur = i >= 0 ? i : 0;
    draw();
    store.refresh().then(function (changed) { if (changed && view === 'lab') draw(); });
  }

  // ---------- page frame ----------
  function draw() {
    editor = null;
    app.textContent = '';
    app.appendChild(header());
    var wrap = el('div', { class: 'wrap' });
    app.appendChild(wrap);
    if (view === 'signin') wrap.appendChild(signInCard());
    else if (view === 'done') wrap.appendChild(doneCard());
    else wrap.appendChild(isFinding(steps[cur]) ? findingCard(steps[cur]) : stepCard(steps[cur]));
    wrap.appendChild(el('div', { id: 'saved', class: 'saved' }));
    wrap.appendChild(el('div', { class: 'copy', id: 'foot' }));
    drawR(); drawStatus();
    if (editor) editor.refresh();
    window.scrollTo(0, 0);
  }

  function header() {
    var h = el('header', { class: 'top' });
    var inner = el('div', { class: 'topIn' });
    inner.appendChild(el('div', { class: 'ttl' }, [el('span', { class: 'eyebrow', text: lab.course_title }), el('b', { text: lab.short || lab.title })]));
    if (view !== 'signin') {
      var bar = el('div', { class: 'steps', role: 'navigation', 'aria-label': 'Steps' });
      steps.forEach(function (s, i) {
        var cls = 'dot' + (stepDone(s) ? ' ok' : stepStarted(s) ? ' part' : '') + (view === 'lab' && i === cur ? ' cur' : '');
        bar.appendChild(el('button', { class: cls, title: s.id + '. ' + s.title, 'aria-label': s.id + ' ' + s.title + (stepDone(s) ? ', done' : ''), text: s.id, onclick: function () { go(i); } }));
      });
      inner.appendChild(bar);
      var sc = score();
      inner.appendChild(el('div', { class: 'score', id: 'score', title: sc.writing + ' of the ' + sc.of + ' points are for your writing in Part C, which your instructor grades.' },
        [el('b', { text: String(sc.now) }), ' / ' + sc.of]));
      inner.appendChild(el('button', { class: 'tog', id: 'varsBtn', text: 'Variables', onclick: toggleVars }));
      inner.appendChild(el('button', { class: 'tog', id: 'restartBtn', text: 'Restart R', title: 'Stops R and starts it again. Your code is kept.', onclick: restartR }));
    }
    h.appendChild(inner);
    return h;
  }
  function refreshHeader() {
    var old = document.querySelector('header.top');
    if (old) old.parentNode.replaceChild(header(), old);
  }
  function go(i) {
    keepCode();
    view = 'lab'; cur = Math.max(0, Math.min(steps.length - 1, i));
    store.state.cur = steps[cur].id; store.save();
    note('', ''); draw();
  }

  // R's loading message (every screen has a place for it)
  function drawR() {
    var box = $('rmsg'); if (!box) return;
    box.textContent = ''; box.className = 'rmsg';
    if (rState === 'loading') {
      var s = Math.round((Date.now() - rStarted) / 1000);
      box.className = 'rmsg loading';
      box.appendChild(el('span', { class: 'spin' }));
      box.appendChild(el('span', { text: 'R is loading (' + s + ' s). The first time takes up to a minute. You can read the step and edit the code while you wait.' }));
    } else if (rState === 'failed') {
      box.className = 'rmsg bad';
      box.appendChild(el('span', { text: 'R could not load. Check your connection, then ' }));
      box.appendChild(el('button', { class: 'link', text: 'try again', onclick: startR }));
      box.appendChild(el('span', { text: '. Your work is safe.' }));
    }
    var b = $('runBtn');
    if (b) { b.disabled = running; b.textContent = running ? 'Running\u2026' : rState === 'ready' ? 'Run' : queued ? 'Will run when R is ready' : 'Run'; }
    var f = $('foot');
    if (f) f.textContent = '\u00a9 2026 Tim Banham. All rights reserved.' + (rSeconds ? '  \u00b7  R loaded in ' + rSeconds + ' s' : '');
  }

  // "Saved on this computer · Sent 2:14"
  function drawStatus() {
    var box = $('saved'); if (!box || !store) return;
    var s = store.status(), who = store.id();
    box.textContent = ''; box.className = 'saved';
    if (who) {
      box.appendChild(el('span', { text: who.name + (who.room ? ' \u00b7 ' + who.room.replace('-', ' \u00b7 ') : '') + '  ' }));
      box.appendChild(el('button', { class: 'link', text: 'Not you?', onclick: function () { keepCode(); store.signOut(); view = 'signin'; draw(); } }));
      box.appendChild(el('br'));
    }
    var txt = 'Saved on this computer.';
    if (s.kind === 'full') { txt = 'This browser can\u2019t save your work (its storage is off or full). Keep this tab open until you finish.'; box.className = 'saved warn'; }
    else if (s.kind === 'local') txt += ' This copy of the lab doesn\u2019t send your work to your instructor.';
    else if (s.kind === 'sent') txt += s.at ? ' Sent to your instructor at ' + clock(s.at) + '.' : '';
    else if (s.kind === 'waiting') txt += ' Sending to your instructor\u2026';
    else if (s.kind === 'retry') { txt += ' No connection right now: it will be sent when the connection is back. Keep working.'; box.className = 'saved warn'; }
    else if (s.kind === 'unchecked') { txt += ' Your name will be checked against the class list when the connection is back. Keep working.'; box.className = 'saved warn'; }
    box.appendChild(el('span', { text: txt }));
    if (s.kind === 'nomatch') {
      box.className = 'saved warn';
      box.appendChild(el('span', { text: ' Your name wasn\u2019t found on the class list, so your work hasn\u2019t been sent yet. ' }));
      box.appendChild(el('button', { class: 'link', text: 'Fix my name', onclick: function () { keepCode(); view = 'signin'; draw(); } }));
    }
  }

  // ---------- sign in ----------
  function signInCard() {
    var card = el('div', { class: 'card' });
    card.appendChild(el('div', { class: 'eyebrow', text: lab.course_title }));
    card.appendChild(el('h1', { text: lab.title }));
    card.appendChild(rich(lab.intro, 'p'));
    var who = store.id(), needApi = store.hasApi();
    var last = el('input', { id: 'sLast', type: 'text', autocomplete: 'family-name', autocapitalize: 'words', value: who ? who.last : '' });
    var l4 = el('input', { id: 'sL4', type: 'text', inputmode: 'numeric', maxlength: '4', autocomplete: 'off', value: who ? who.l4 : '' });
    var first = el('input', { id: 'sFirst', type: 'text', autocomplete: 'given-name', value: who ? who.first : '' });
    var firstRow = el('label', { class: 'field hide', id: 'sFirstRow' }, [el('span', { text: 'First name' }), first]);
    var msg = el('div', { class: 'fb', id: 'sMsg', role: 'status' });
    var btn = el('button', { class: 'primary', id: 'sGo', text: 'Start the lab' });
    function submit(ev) {
      ev.preventDefault();
      if (!last.value.trim()) { msg.className = 'fb no'; msg.textContent = needApi ? 'Type your last name.' : 'Type your name.'; return; }
      if (needApi && !/^\d{4}$/.test(l4.value.trim())) { msg.className = 'fb no'; msg.textContent = 'Type the last 4 digits of your W number.'; return; }
      btn.disabled = true; msg.className = 'fb'; msg.textContent = 'Checking the class list\u2026';
      store.signIn(last.value, l4.value, first.value).then(function (r) {
        btn.disabled = false;
        if (r.ok) { enterLab(); return; }
        if (r.needFirst) firstRow.classList.remove('hide');
        msg.className = 'fb no'; msg.textContent = r.error;
      });
    }
    var form = el('form', { class: 'signin', onsubmit: submit }, [
      el('label', { class: 'field' }, [el('span', { text: needApi ? 'Last name' : 'Your name' }), last]),
      needApi ? el('label', { class: 'field' }, [el('span', { text: 'Last 4 digits of your W number' }), l4]) : null,
      firstRow, btn, msg
    ]);
    card.appendChild(form);
    if (!needApi) card.appendChild(el('p', { class: 'small', text: 'This copy of the lab keeps your work on this computer only.' }));
    card.appendChild(el('div', { id: 'rmsg', class: 'rmsg' }));
    return card;
  }

  // ---------- code box, output ----------
  function codeBox(value) {
    var host = el('div', { class: 'code' });
    if (window.CodeMirror) {
      editor = window.CodeMirror(host, {
        value: value, mode: 'r', lineNumbers: true, matchBrackets: true, autoCloseBrackets: true, indentUnit: 2, tabSize: 2,
        viewportMargin: Infinity, lineWrapping: true,
        extraKeys: { 'Ctrl-Enter': run, 'Cmd-Enter': run, Tab: function (cm) { cm.replaceSelection('  '); }, 'Shift-Tab': false, Esc: function () { $('runBtn').focus(); } }
      });
      editor.on('change', function () { clearTimeout(codeBox.t); codeBox.t = setTimeout(keepCode, 800); });
    } else {   // CodeMirror is part of the site, so this is only a safety net
      var ta = el('textarea', { class: 'plain', spellcheck: 'false' }); ta.value = value;
      ta.addEventListener('keydown', function (ev) { if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); run(); } });
      host.appendChild(ta);
      editor = { getValue: function () { return ta.value; }, setValue: function (v) { ta.value = v; }, refresh: function () {}, focus: function () { ta.focus(); }, replaceSelection: function (t) { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end'); } };
    }
    return host;
  }
  // remember what is in the code box (kept in the browser; sent with the next batch)
  function keepCode() {
    if (!editor || view !== 'lab') return;
    var s = steps[cur], code = editor.getValue(), rec = isFinding(s) ? store.finding(s.id) : store.step(s.id);
    if (rec.code === code || (rec.code == null && code === (s.starter || ''))) return;
    rec.code = code; store.changed(s.id);
  }
  function runRow(extra) {
    var mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
    return el('div', { class: 'runRow' }, [
      el('button', { class: 'primary', id: 'runBtn', text: 'Run', onclick: run }),
      el('span', { class: 'key', text: (mac ? '\u2318' : 'Ctrl') + ' + Enter' })
    ].concat(extra || []));
  }
  function outBox() { return el('div', { id: 'out', class: 'out', 'aria-live': 'polite' }); }
  function showOutput(res) {
    var out = $('out'); if (!out) return;
    out.textContent = '';
    if (!res) return;
    var text = res.out.filter(function (o) { return !o.err; }).map(function (o) { return o.text; }).join('\n');
    if (text) out.appendChild(el('pre', { class: 'rout', text: text }));
    var err = res.out.filter(function (o) { return o.err; }).map(function (o) { return o.text; }).join('\n');
    if (err) out.appendChild(el('pre', { class: 'rout warnText', text: err }));
    res.warnings.forEach(function (w) { out.appendChild(el('pre', { class: 'rout warnText', text: 'Warning: ' + w })); });
    if (res.error) out.appendChild(el('pre', { class: 'rout errText', text: res.error }));
    (res.images || []).slice(-4).forEach(function (im) {
      var c = el('canvas', { class: 'plot', width: im.width, height: im.height, role: 'img', 'aria-label': 'The graph your code made' });
      c.getContext('2d').drawImage(im, 0, 0);
      if (im.close) im.close();
      out.appendChild(c);
    });
    res.images = [];
    if (!out.firstChild) out.appendChild(el('div', { class: 'quiet', text: 'The code ran. It printed nothing.' }));
  }
  function note(kind, text) {
    var n = $('note'); if (!n) return;
    n.className = 'fb ' + kind; n.textContent = '';
    if (text) n.appendChild(rich(text));
  }

  function run() {
    if (view !== 'lab' || running || !editor) return;
    if (rState !== 'ready') { if (rState === 'loading') { queued = true; drawR(); } return; }
    var s = steps[cur], code = editor.getValue(), token = runToken;
    (isFinding(s) ? store.finding(s.id) : store.step(s.id)).code = code;   // what was run is what is kept, even untouched starter code
    running = true; drawR(); note('', '');
    clearTimeout(slowTimer);
    slowTimer = setTimeout(function () { if (running) note('wait', 'Still running\u2026 If it never finishes, press **Restart R** at the top. Your code is kept.'); }, 12000);
    var finish = function () { if (token !== runToken) return; running = false; clearTimeout(slowTimer); drawR(); };
    eng.run(s, code).then(function (res) {
      if (token !== runToken) return;
      lastOut[s.id] = true;
      showOutput(res);
      return isFinding(s) ? afterFinding(s, code, res) : afterStep(s, res);
    }).then(finish, function (e) {
      finish();
      if (token === runToken) note('no', 'R stopped working (' + String((e && e.message) || e) + '). Press **Restart R** at the top. Your code is kept.');
    });
  }

  // ---------- a guided step ----------
  function stepCard(s) {
    var st = store.step(s.id), part = lab.parts.filter(function (p) { return p.steps.indexOf(s) >= 0; })[0];
    var card = el('div', { class: 'card' });
    card.appendChild(el('div', { class: 'eyebrow', text: part.title }));
    card.appendChild(el('h2', {}, [el('span', { class: 'sid', text: s.id }), s.title, st.done ? el('span', { class: 'pill ok', text: 'Done' }) : null]));
    card.appendChild(rich(s.text, 'p'));
    card.appendChild(el('div', { id: 'rmsg', class: 'rmsg' }));
    card.appendChild(codeBox(st.code == null ? s.starter : st.code));
    card.appendChild(runRow([
      el('button', { class: 'tog', text: 'Start over', title: 'Puts the starter code back', onclick: function () { editor.setValue(s.starter); editor.focus(); } }),
      el('button', { class: 'tog' + (st.tries >= 3 && !st.done || st.shown ? '' : ' hide'), id: 'showBtn', text: 'Show me', onclick: function () { showMe(s); } })
    ]));
    card.appendChild(el('div', { id: 'shown' }));
    card.appendChild(outBox());
    card.appendChild(el('div', { id: 'note', class: 'fb', role: 'status' }));
    card.appendChild(el('div', { id: 'qs' }));
    card.appendChild(navRow());
    setTimeout(function () { drawQuestions(s); if (st.shown) showMe(s, true); }, 0);
    return card;
  }
  function navRow() {
    var last = cur === steps.length - 1, done = stepDone(steps[cur]);
    return el('div', { class: 'nav' }, [
      el('button', { text: '\u2190 Back', disabled: cur === 0, onclick: function () { go(cur - 1); } }),
      el('button', { id: 'nextBtn', class: done ? 'primary' : '', text: last ? 'Finish' : 'Next \u2192', onclick: function () { if (last) { keepCode(); view = 'done'; draw(); } else go(cur + 1); } })
    ]);
  }
  function miss(s) {
    var st = store.step(s.id);
    st.tries = (st.tries || 0) + 1;
    if (st.tries >= 3 && !st.done && $('showBtn')) $('showBtn').classList.remove('hide');
    store.changed(s.id);
  }
  function showMe(s, quiet) {
    var st = store.step(s.id), box = $('shown');
    if (!box) return;
    if (!st.shown) { st.shown = true; store.changed(s.id); }
    box.textContent = '';
    box.appendChild(el('div', { class: 'shown' }, [
      el('div', { class: 'small', text: 'Here is code that works. Put it in the code box, then run it yourself.' }),
      el('pre', { class: 'rout', text: s.solution }),
      el('button', { class: 'tog', text: 'Put it in the code box', onclick: function () { editor.setValue(s.solution); editor.focus(); } })
    ]));
    if (!quiet) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function afterStep(s, res) {
    var st = store.step(s.id);
    if (res.error) {
      miss(s);
      note('no', E.advise(hints, res, eng.columns()) || 'R found a problem in the code. Read the red message, or press Start over.');
      return;
    }
    return eng.check(s).then(function (c) {
      answers[s.id] = c;
      if (c.miss.length) {
        var flagged = E.advise(hints, res, eng.columns());   // e.g. the result is NA or NULL
        if (!st.ok) miss(s);
        note('no', flagged || E.explain(s, c.miss));
        return;
      }
      st.ok = true;
      var more = (s.ask || []).length || s.choose;
      note('ok', more && !st.done ? 'That works. Now answer below.' : 'That works.');
      settle(s);
      drawQuestions(s);
    });
  }
  // a step is done when its code has passed and every question under it is right
  function settle(s) {
    var st = store.step(s.id), asks = s.ask || [];
    var was = st.done;
    if (st.ok && asks.every(function (a, i) { return (st.ansOk || [])[i]; }) && (!s.choose || st.pickOk)) st.done = true;
    store.changed(s.id, st.done && !was);
    refreshHeader();
    if (st.done && !was) {
      var nb = $('nextBtn'); if (nb) nb.className = 'primary';
      var h = document.querySelector('.card h2'); if (h && !h.querySelector('.pill')) h.appendChild(el('span', { class: 'pill ok', text: 'Done' }));
      if ($('showBtn') && !st.shown) $('showBtn').classList.add('hide');
    }
  }
  function drawQuestions(s) {
    var box = $('qs'); if (!box) return;
    var st = store.step(s.id);
    box.textContent = '';
    if (!st.ok && !st.done) return;
    (s.ask || []).forEach(function (a, i) { box.appendChild(askRow(s, a, i)); });
    if (s.choose) box.appendChild(chooseBlock(s));
  }
  function askRow(s, a, i) {
    var st = store.step(s.id);
    st.ans = st.ans || []; st.ansOk = st.ansOk || [];
    var right = !!st.ansOk[i];
    var input = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', id: 'ans' + i, value: st.ans[i] || '', disabled: right, 'aria-label': a.label });
    var fb = el('div', { class: 'fb ' + (right ? 'ok' : ''), text: right ? 'Correct.' : '' });
    var btn = el('button', { class: 'tog', text: 'Check', disabled: right });
    function check(ev) {
      ev.preventDefault();
      var typed = input.value;
      var judgeIt = function (c) {
        var hv = [], off = 0;
        (s.ask || []).forEach(function (x, k) { var n = (x.hints || []).length; if (k === i) hv = c.hints.slice(off, off + n); off += n; });
        var j = E.judge(typed, c.answers[i], hv, a.unit);
        st.ans[i] = typed;
        if (j.ok) {
          st.ansOk[i] = true; input.disabled = true; btn.disabled = true;
          fb.className = 'fb ok'; fb.textContent = 'Correct.';
          settle(s);
          return;
        }
        fb.className = 'fb no';
        if (j.why === 'blank' || j.why === 'nan') { fb.textContent = 'Type a number.'; store.changed(s.id); return; }
        fb.textContent = typeof j.why === 'number' ? a.hints[j.why].message
          : j.why === 'proportion' ? 'That is a proportion. Multiply by 100 to get a percent.'
          : 'Not quite. Read R\u2019s output again. Rounding to 1 decimal place is fine.';
        miss(s);
      };
      if (answers[s.id]) { judgeIt(answers[s.id]); return; }
      if (rState !== 'ready' || eng.busy()) { fb.className = 'fb'; fb.textContent = 'R is busy. Try again in a moment.'; return; }
      eng.check(s).then(function (c) { answers[s.id] = c; judgeIt(c); }, function () { fb.className = 'fb'; fb.textContent = 'R is busy. Try again in a moment.'; });
    }
    return el('form', { class: 'ask', onsubmit: check }, [
      el('label', { for: 'ans' + i, text: a.label }),
      el('div', { class: 'askRow' }, [input, a.unit ? el('span', { class: 'unit', text: a.unit }) : null, btn]),
      fb
    ]);
  }
  function chooseBlock(s) {
    var st = store.step(s.id), q = s.choose, who = store.id();
    st.wrong = st.wrong || [];
    var wrap = el('div', { class: 'choose' }, el('div', { class: 'q', text: q.prompt }));
    var fb = el('div', { class: 'fb ' + (st.pickOk ? 'ok' : ''), text: st.pickOk ? 'Correct.' : '' });
    var grid = el('div', { class: 'grid' });
    shuffled(q.choices.length, (who ? who.last + who.l4 : '') + s.id).forEach(function (k, pos) {
      var b = el('button', { class: 'choice' + (st.pickOk && k === q.correct ? ' correct' : st.wrong.indexOf(k) >= 0 ? ' wrong' : ''), disabled: st.pickOk || st.wrong.indexOf(k) >= 0 },
        [el('span', { class: 'L', text: 'ABCDE'[pos] }), el('span', { class: 'T', text: q.choices[k] })]);
      b.addEventListener('click', function () {
        st.pick = k;
        if (k === q.correct) {
          st.pickOk = true;
          [].forEach.call(grid.children, function (c) { c.disabled = true; });
          b.className = 'choice correct'; fb.className = 'fb ok'; fb.textContent = 'Correct.';
          settle(s);
        } else {
          st.wrong.push(k); b.className = 'choice wrong'; b.disabled = true;
          fb.className = 'fb no'; fb.textContent = 'Not that one. Look at the graph again and choose another.';
          store.changed(s.id);
        }
      });
      grid.appendChild(b);
    });
    wrap.appendChild(grid); wrap.appendChild(fb);
    return wrap;
  }

  // ---------- Part C: a finding ----------
  function usedVars() { return eng && rState === 'ready' ? eng.graphed() : E.graphed(lab, (vars || []).map(function (v) { return v.name; })); }
  function findingCard(s) {
    var f = store.finding(s.id), part = lab.parts.filter(function (p) { return p.steps.indexOf(s) >= 0; })[0];
    var card = el('div', { class: 'card' });
    card.appendChild(el('div', { class: 'eyebrow', text: part.title }));
    card.appendChild(el('h2', {}, [el('span', { class: 'sid', text: s.id }), s.title]));
    card.appendChild(rich(s.text, 'p'));
    card.appendChild(el('div', { id: 'rmsg', class: 'rmsg' }));

    var picker = el('div', { class: 'picker', id: 'picker' });
    card.appendChild(picker);
    function drawPicker() {
      picker.textContent = '';
      var gi = f.g == null ? 0 : f.g, g = s.graphs[gi], used = usedVars();
      var gsel = el('select', { id: 'pickGraph', 'aria-label': 'Graph' }, s.graphs.map(function (x, i) { return el('option', { value: i, text: x.name, selected: i === gi }); }));
      gsel.addEventListener('change', function () { f.g = Number(gsel.value); f.v = []; store.save(); drawPicker(); });
      picker.appendChild(el('label', { class: 'field' }, [el('span', { text: 'Graph' }), gsel]));
      var sels = g.pick.map(function (p, k) {
        var list = (vars || []).filter(function (v) { return v.type === p.type && used.indexOf(v.name) < 0; });
        var sel = el('select', { id: 'pickVar' + k, 'aria-label': p.label }, [el('option', { value: '', text: 'Choose\u2026' })].concat(list.map(function (v) {
          return el('option', { value: v.name, text: v.name + '  (' + v.means + ')', selected: (f.v || [])[k] === v.name });
        })));
        sel.addEventListener('change', function () { f.v = sels.map(function (x) { return x.value; }); store.save(); });
        picker.appendChild(el('label', { class: 'field' }, [el('span', { text: p.label }), sel]));
        return sel;
      });
      picker.appendChild(el('button', { class: 'tog', id: 'writeBtn', text: 'Write the starter code', onclick: function () {
        var picks = sels.map(function (x) { return x.value; });
        if (picks.some(function (p) { return !p; })) { note('no', 'Choose ' + (picks.length > 1 ? 'the variables' : 'a variable') + ' first.'); return; }
        if (picks.length === 2 && picks[0] === picks[1]) { note('no', 'Choose two different variables.'); return; }
        var code = g.starter.replace(/\$\{(\d)\}/g, function (_, k) { return '$' + picks[k - 1]; }).replace(/\{(\d)\}/g, function (_, k) { return picks[k - 1]; });
        var now = editor.getValue().trim();
        if (now && now !== (f.starter || '').trim() && !window.confirm('Replace the code in the box with new starter code?')) return;
        f.g = gi; f.v = picks; f.starter = code;
        editor.setValue(code); note('', ''); keepCode(); editor.focus();
      } }));
    }
    drawPicker();
    if (!vars) setTimeout(function retry() { if (vars) { if ($('picker') === picker) drawPicker(); } else setTimeout(retry, 300); }, 300);

    card.appendChild(codeBox(f.code || ''));
    card.appendChild(runRow());
    card.appendChild(outBox());
    card.appendChild(el('div', { id: 'note', class: 'fb', role: 'status' }));
    card.appendChild(el('div', { id: 'pts', class: 'pts' }));

    var ta = el('textarea', { id: 'writing', class: 'writing', rows: '5', placeholder: 'Write here.' });
    ta.value = f.writing || '';
    ta.addEventListener('input', function () {
      f.writing = ta.value; drawWriting();
      clearTimeout(findingCard.t); findingCard.t = setTimeout(function () { store.changed(s.id); refreshHeader(); }, 800);
    });
    ta.addEventListener('blur', function () { clearTimeout(findingCard.t); f.writing = ta.value; store.changed(s.id, true); refreshHeader(); });
    card.appendChild(el('div', { class: 'write' }, [
      el('label', { for: 'writing', class: 'q', text: 'Your finding' }),
      el('p', { class: 'small left', text: s.write }),
      ta, el('div', { id: 'wcheck', class: 'small left' }),
      el('div', { id: 'tim' })
    ]));
    card.appendChild(navRow());
    setTimeout(function () { drawPoints(s); drawWriting(); drawTim(s); }, 0);
    return card;
  }
  function drawPoints(s) {
    var box = $('pts'); if (!box) return;
    var f = store.finding(s.id), pts = f.pts || [], ran = !!f.ran;
    var kind = s.fns.map(function (x) { return x === 'barplot' ? 'a bar graph' : x === 'hist' ? 'a histogram' : 'a boxplot'; }).join(' or ');
    var rows = [
      ['The code runs and makes ' + kind, pts[0]],
      ['The title and axis labels are filled in', pts[1]],
      ['It uses variables that Parts A and B didn\u2019t graph', pts[2], f.reused && f.reused.length ? ' (already graphed: ' + f.reused.join(', ') + ')' : '']
    ];
    box.textContent = '';
    box.appendChild(el('div', { class: 'q', text: 'Points for the graph: ' + pts.filter(Boolean).length + ' of 3' }));
    rows.forEach(function (r) {
      box.appendChild(el('div', { class: 'pt ' + (r[1] ? 'ok' : ran ? 'no' : '') }, [el('span', { class: 'mark', text: r[1] ? '\u2713' : ran ? '\u2717' : '\u25cb' }), r[0] + (r[1] ? '' : r[2] || '')]));
    });
    box.appendChild(el('div', { class: 'small left', text: 'These follow the code you ran last. Your instructor gives 2 more points for the writing.' }));
  }
  function drawWriting() {
    var box = $('wcheck'), ta = $('writing'); if (!box || !ta) return;
    var t = ta.value.trim(), sentences = (t.match(/[^.!?]+[.!?]+/g) || []).length + (/[^.!?\s]\s*$/.test(t) && t ? 1 : 0);
    box.textContent = !t ? '' : (sentences < 2 ? 'Write at least 2 sentences. ' : sentences > 4 ? 'That is more than 4 sentences, which is fine if you need them. ' : '') +
      (/\d/.test(t) ? '' : 'Include at least one number from the graph or the R output.');
  }
  function drawTim(s) {
    var box = $('tim'); if (!box) return;
    var f = store.finding(s.id);
    box.textContent = '';
    if (f.tim == null && !f.note) return;
    box.appendChild(el('div', { class: 'timNote' }, [
      el('b', { text: f.tim == null ? 'From your instructor' : 'Writing: ' + f.tim + ' of 2 points' }),
      f.note ? el('div', { text: f.note }) : null
    ]));
  }
  function afterFinding(s, code, res) {
    var f = store.finding(s.id);
    f.ran = true;
    return eng.finding(s, code).then(function (p) {
      f.pts = [p.graph, p.labels, p.isNew]; f.reused = p.reused; f.code = code;
      store.changed(s.id, true);
      drawPoints(s); refreshHeader();
      if (res.error) note('no', E.advise(hints, res, eng.columns()) || 'R found a problem in the code. Read the red message.');
      else if (!p.graph) note('no', 'The code ran, but it didn\u2019t make ' + (s.kind === 'categorical' ? 'a bar graph. Use `barplot()`.' : 'a histogram or a boxplot. Use `hist()` or `boxplot()`.'));
      else if (!p.labels) note('no', 'Fill in the title and the axis labels: type between the quotes after `main =`, `xlab =` and `ylab =`.');
      else if (!p.isNew) note('no', p.reused.length ? 'Parts A and B already graphed `' + p.reused.join('`, `') + '`. Choose a different variable.' : 'Graph one of the survey\u2019s variables, written as `data$name`.');
      else note('ok', 'Your graph earns all 3 points. Now write about it below.');
    });
  }

  // ---------- the end ----------
  function doneCard() {
    var sc = score(), card = el('div', { class: 'card done' });
    var left = steps.filter(function (s) { return !stepDone(s); });
    card.appendChild(el('div', { class: 'eyebrow', text: lab.title }));
    card.appendChild(el('div', { class: 'big' }, [String(sc.now), el('span', { text: ' / ' + sc.of })]));
    card.appendChild(el('p', { text: sc.graded < sc.findings ? 'So far. Your instructor grades the writing in Part C (' + sc.writing + ' points) after class.' : 'Your instructor has graded your writing.' }));
    if (left.length) {
      card.appendChild(el('p', { class: 'q', text: 'Not finished yet:' }));
      var list = el('div', { class: 'todo' });
      left.forEach(function (s) { list.appendChild(el('button', { class: 'tog', text: s.id + '. ' + s.title, onclick: function () { go(steps.indexOf(s)); } })); });
      card.appendChild(list);
    } else card.appendChild(el('p', { class: 'fb ok', text: 'Every step is finished.' }));
    card.appendChild(el('p', { class: 'small', text: 'You can go back and change anything. Before you close this page, check the line below says your work was sent.' }));
    card.appendChild(el('div', { class: 'nav' }, el('button', { text: '\u2190 Back to the lab', onclick: function () { go(cur); } })));
    store.retryNow();
    return card;
  }

  // ---------- variable list ----------
  function toggleVars() {
    var p = $('vars');
    if (p) { p.parentNode.removeChild(p); return; }
    p = el('aside', { id: 'vars', class: 'vars', 'aria-label': 'Variable list' });
    p.appendChild(el('div', { class: 'varsHead' }, [el('b', { text: 'Variables in data' }), el('button', { class: 'link', text: 'Close', onclick: toggleVars })]));
    p.appendChild(el('p', { class: 'small left', text: (lab.data.about || '') + ' Click a name to put it in your code. Write a variable as data$name.' }));
    ['categorical', 'numerical'].forEach(function (type) {
      p.appendChild(el('div', { class: 'eyebrow', text: type === 'categorical' ? 'Categorical (words)' : 'Numerical (numbers)' }));
      (vars || []).filter(function (v) { return v.type === type; }).forEach(function (v) {
        p.appendChild(el('div', { class: 'var' }, [
          el('button', { class: 'vname', text: v.name, title: 'Put ' + v.name + ' in the code box', onclick: function () { if (editor) { editor.replaceSelection(v.name); editor.focus(); } } }),
          el('span', { text: v.means })
        ]));
      });
    });
    document.body.appendChild(p);
  }
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && $('vars')) toggleVars(); });

})();
