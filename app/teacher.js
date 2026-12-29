/* The grading page:  teacher/?lab=240-lab1#k=<your MathPoll teacher key>
   Shows each student's Part C graphs (drawn again from their saved code, in R in this browser) beside their
   writing, with 0 / 1 / 2 buttons and an optional comment. Scores go straight to the lab's tab in MathPoll.
     left / right arrow   previous / next student          up / down arrow   which write-up
     0, 1, 2              score the highlighted write-up   (keys are off while you type a comment)
   The key is read from after the # so it is never sent to the web host, and kept in this browser. */
(function () {
  'use strict';
  var app = document.getElementById('app'), ROOT = app.getAttribute('data-root') || '', V = app.getAttribute('data-v') || '1';
  var E = window.LabEngine;
  var q = new URLSearchParams(location.search), LAB_ID = q.get('lab') || '240-lab1';
  var key = '', config, lab, eng, data = null, list = [], at = 0, active = 0, room = '', todoOnly = false;
  var rReady = false, drawToken = 0, graphs = {};   // sid|finding -> { out, canvas } drawn this visit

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
  function $(id) { return document.getElementById(id); }
  function fetchJson(path) { return fetch(ROOT + path + '?v=' + V, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(path + ': ' + r.status); return r.json(); }); }
  function post(fn, args) {
    return fetch(config.api, { method: 'POST', body: JSON.stringify({ fn: fn, args: args }) })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (r) { if (r && r.error) throw new Error(r.error); return r; });
  }
  function message(text, bad) {
    app.textContent = '';
    app.appendChild(el('div', { class: 'wrap' }, el('div', { class: 'card' + (bad ? ' bad' : '') }, text)));
  }

  try { key = (/[#&]k=([A-Za-z0-9]+)/.exec(location.hash) || [])[1] || localStorage.getItem('labs:teacher:key') || ''; } catch (e) {}

  Promise.all([fetchJson('app/config.json'), fetchJson('labs/' + LAB_ID + '.json')]).then(function (a) {
    config = a[0]; lab = a[1];
    document.title = lab.short + ' \u00b7 grading';
    if (!config.api) { message('This copy of the labs site isn\u2019t connected to MathPoll yet (app/config.json has no "api" address).', true); return; }
    if (!key) { askKey(''); return; }
    load();
  }).catch(function (e) { message('Could not load (' + e.message + ').', true); });

  function askKey(why) {
    var input = el('input', { type: 'password', id: 'key', autocomplete: 'off' });
    app.textContent = '';
    app.appendChild(el('div', { class: 'wrap' }, el('form', { class: 'card', onsubmit: function (ev) { ev.preventDefault(); key = input.value.trim(); load(); } }, [
      el('h1', { text: lab.short + ' grading' }),
      why ? el('p', { class: 'fb no', text: why }) : null,
      el('label', { class: 'field' }, [el('span', { text: 'Your MathPoll teacher key (the k=\u2026 part of your teacher link)' }), input]),
      el('button', { class: 'primary', text: 'Open' })
    ])));
    input.focus();
  }

  function load() {
    message('Loading the class\u2026');
    post('labTeacher', [key, LAB_ID]).then(function (d) {
      data = d;
      try { localStorage.setItem('labs:teacher:key', key); history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      pick(); draw(); startR();
    }, function (e) {
      if (/authorized/i.test(e.message)) { try { localStorage.removeItem('labs:teacher:key'); } catch (x) {} askKey('That key didn\u2019t work.'); }
      else message('MathPoll didn\u2019t answer (' + e.message + '). Reload to try again.', true);
    });
  }
  function startR() {
    rReady = false;
    var base = config.webr || 'https://webr.r-wasm.org/v0.6.1/';
    var go = eng ? eng.restart() : Promise.all([
      import(base + 'webr.mjs'),
      fetch(ROOT + 'app/lab.R?v=' + V, { cache: 'no-cache' }).then(function (r) { return r.text(); }),
      fetch(ROOT + 'data/' + lab.data.file + '?v=' + V).then(function (r) { return r.arrayBuffer(); })
    ]).then(function (a) { eng = E.create({ mod: a[0], baseUrl: base, labR: a[1], csv: new Uint8Array(a[2]), lab: lab }); return eng.start(); });
    go.then(function () { rReady = true; drawGraphs(); }, function (e) {
      eng = null;
      var n = $('rnote'); if (n) n.textContent = 'R could not load (' + ((e && e.message) || e) + '), so graphs can\u2019t be drawn. You can still read the code and writing.';
    });
  }

  function findings() { return E.steps(lab).filter(function (s) { return s.type === 'finding'; }); }
  function hasWork(st) { return st.find.some(function (f) { return f.code || f.writing; }); }
  function needs(st) { return st.find.some(function (f) { return (f.code || f.writing) && f.tim == null; }); }
  function pick() {
    var keep = list[at] ? list[at].sid : '';
    list = data.students.filter(function (st) { return (!room || st.room === room) && (!todoOnly || needs(st)); });
    at = Math.max(0, list.findIndex(function (st) { return st.sid === keep; }));
  }

  function draw() {
    app.textContent = '';
    var all = data.students, withWork = all.filter(hasWork), left = all.filter(needs).length;
    var roomSel = el('select', { id: 'room', 'aria-label': 'Section' }, [el('option', { value: '', text: 'All sections' })].concat(data.rooms.map(function (r) {
      return el('option', { value: r, text: r.replace('-', ' \u00b7 '), selected: r === room });
    })));
    roomSel.addEventListener('change', function () { room = roomSel.value; pick(); draw(); drawGraphs(); });
    var todo = el('input', { type: 'checkbox', id: 'todo', checked: todoOnly });
    todo.addEventListener('change', function () { todoOnly = todo.checked; pick(); draw(); drawGraphs(); });
    app.appendChild(el('header', { class: 'top' }, el('div', { class: 'topIn' }, [
      el('div', { class: 'ttl' }, [el('span', { class: 'eyebrow', text: lab.course_title + ' \u00b7 grading' }), el('b', { text: lab.short })]),
      roomSel,
      el('label', { class: 'check' }, [todo, ' Only write-ups to score']),
      el('div', { class: 'score', id: 'count', text: all.length + ' of ' + data.onRoster + ' students started \u00b7 ' + withWork.length + ' with Part C \u00b7 ' + left + ' to score' }),
      el('button', { class: 'tog', text: 'Restart R', title: 'If a student\u2019s code never finishes', onclick: function () { graphs = {}; startR(); draw(); } })
    ])));
    var wrap = el('div', { class: 'wrap wide' });
    app.appendChild(wrap);
    var st = list[at];
    if (!st) {
      wrap.appendChild(el('div', { class: 'card', text: all.length ? 'No students match. Change the section, or untick "Only write-ups to score".' : 'No student has sent any work for this lab yet.' }));
      wrap.appendChild(links());
      return;
    }
    active = Math.min(active, st.find.length - 1);
    wrap.appendChild(el('div', { class: 'who' }, [
      el('button', { class: 'tog', id: 'prev', text: '\u2190', 'aria-label': 'Previous student', disabled: at === 0, onclick: function () { move(-1); } }),
      el('div', {}, [el('h2', { id: 'name', text: st.name }),
        el('div', { class: 'small left', text: st.room.replace('-', ' \u00b7 ') + '  \u00b7  guided steps ' + st.guided + ' of ' + data.steps + '  \u00b7  total ' + st.total + ' of ' + data.points + '  \u00b7  student ' + (at + 1) + ' of ' + list.length })]),
      el('button', { class: 'tog', id: 'next', text: '\u2192', 'aria-label': 'Next student', disabled: at === list.length - 1, onclick: function () { move(1); } })
    ]));
    wrap.appendChild(el('div', { id: 'rnote', class: 'small left' }));
    var defs = findings();
    st.find.forEach(function (f, i) {
      var def = defs.filter(function (d) { return d.id === f.id; })[0] || { title: f.id };
      var note = el('input', { type: 'text', class: 'note', id: 'note' + i, placeholder: 'Comment for the student (optional)', value: f.note || '', maxlength: '500' });
      note.addEventListener('change', function () { grade(st, f, f.tim, note.value); });
      note.addEventListener('focus', function () { setActive(i); });
      var btns = el('div', { class: 'marks' }, [0, 1, 2].map(function (p) {
        return el('button', { class: 'mark' + (f.tim === p ? ' on' : ''), text: String(p), 'aria-pressed': f.tim === p ? 'true' : 'false', onclick: function () { setActive(i); grade(st, f, p, note.value); } });
      }).concat([el('span', { class: 'small', id: 'st' + i, text: f.tim == null ? 'not scored' : '' })]));
      wrap.appendChild(el('div', { class: 'card pair' + (i === active ? ' active' : ''), id: 'pair' + i, onclick: function () { setActive(i); } }, [
        el('div', { class: 'gcol' }, [
          el('div', { class: 'eyebrow', text: f.id + ' \u00b7 ' + def.title + ' \u00b7 graph ' + f.page + ' of ' + data.pagePts }),
          el('div', { id: 'graph' + i, class: 'graph' }, f.code ? el('div', { class: 'quiet', text: 'Drawing\u2026' }) : el('div', { class: 'quiet', text: 'No code saved.' })),
          f.code ? el('details', {}, [el('summary', { text: 'Their code' }), el('pre', { class: 'rout', text: f.code })]) : null
        ]),
        el('div', { class: 'wcol' }, [
          el('div', { class: 'eyebrow', text: 'Writing (0 to ' + data.writingPts + ')' }),
          el('div', { class: 'theirs' + (f.writing ? '' : ' quiet'), text: f.writing || 'Nothing written.' }),
          btns, note
        ])
      ]));
    });
    wrap.appendChild(el('div', { class: 'small', text: '\u2190 \u2192 change student \u00b7 \u2191 \u2193 change write-up \u00b7 0 1 2 score it' }));
    wrap.appendChild(links());
  }
  function links() {
    var base = location.href.replace(/teacher\/.*$/, '') + LAB_ID.replace('-', '/') + '/';
    return el('details', { class: 'links' }, [el('summary', { text: 'Student links for each section' })].concat(data.rooms.map(function (r) {
      return el('div', {}, [el('b', { text: r.replace('-', ' \u00b7 ') + '  ' }), el('a', { href: base + '?room=' + r, text: base + '?room=' + r })]);
    })));
  }
  function setActive(i) {
    if (i === active) return;
    active = i;
    [].forEach.call(document.querySelectorAll('.pair'), function (p, k) { p.classList.toggle('active', k === i); });
  }
  function move(d) {
    var n = at + d;
    if (n < 0 || n >= list.length) return;
    at = n; active = 0; draw(); drawGraphs();
  }

  // draw the student's graphs again from their saved code, one after the other
  function drawGraphs() {
    var st = list[at], token = ++drawToken;
    if (!st || !rReady || !eng) return;
    var defs = findings(), chain = Promise.resolve();
    st.find.forEach(function (f, i) {
      var def = defs.filter(function (d) { return d.id === f.id; })[0];
      if (!f.code || !def) return;
      chain = chain.then(function () {
        if (token !== drawToken) return;
        var k = st.sid + '|' + f.id + '|' + f.code, have = graphs[k];
        if (have) { show(i, have); return; }
        return eng.run(def, f.code).then(function (res) {
          var g = { text: res.out.map(function (o) { return o.text; }).join('\n'), error: res.error, canvases: res.images.slice(-2).map(function (im) {
            var c = el('canvas', { class: 'plot', width: im.width, height: im.height, role: 'img', 'aria-label': st.name + ', graph for ' + f.id });
            c.getContext('2d').drawImage(im, 0, 0); if (im.close) im.close(); return c;
          }) };
          graphs[k] = g;
          if (token === drawToken) show(i, g);
        });
      });
    });
    chain.catch(function () { var n = $('rnote'); if (n) n.textContent = 'R stopped while drawing. Press Restart R.'; });
  }
  function show(i, g) {
    var box = $('graph' + i); if (!box) return;
    box.textContent = '';
    g.canvases.forEach(function (c) { box.appendChild(c); });
    if (g.error) box.appendChild(el('pre', { class: 'rout errText', text: g.error }));
    if (g.text) box.appendChild(el('pre', { class: 'rout', text: g.text }));
    if (!g.canvases.length && !g.error) box.appendChild(el('div', { class: 'quiet', text: 'The code runs but draws no graph.' }));
  }

  function grade(st, f, pts, note) {
    var i = st.find.indexOf(f), status = $('st' + i);
    if (status) status.textContent = 'saving\u2026';
    return post('labGrade', [key, LAB_ID, st.sid, f.id, pts == null ? '' : pts, note]).then(function (r) {
      f.tim = pts == null ? null : pts; f.note = note; st.total = r.total;
      if (list[at] !== st) return;
      var pair = $('pair' + i);
      if (pair) [].forEach.call(pair.querySelectorAll('.mark'), function (b, p) { b.classList.toggle('on', p === f.tim); b.setAttribute('aria-pressed', p === f.tim ? 'true' : 'false'); });
      if (status) status.textContent = 'saved';
      var c = $('count'), all = data.students;
      if (c) c.textContent = all.length + ' of ' + data.onRoster + ' students started \u00b7 ' + all.filter(hasWork).length + ' with Part C \u00b7 ' + all.filter(needs).length + ' to score';
    }, function (e) { if (status) { status.textContent = 'NOT saved (' + e.message + '). Try again.'; status.className = 'small fb no'; } });
  }

  document.addEventListener('keydown', function (ev) {
    if (!data || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    var t = ev.target, typing = t && (t.tagName === 'INPUT' && t.type !== 'checkbox' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    if (typing) { if (ev.key === 'Escape' || ev.key === 'Enter') t.blur(); return; }
    var st = list[at]; if (!st) return;
    if (ev.key === 'ArrowRight') { ev.preventDefault(); move(1); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); move(-1); }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); setActive(Math.min(st.find.length - 1, active + 1)); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); setActive(Math.max(0, active - 1)); }
    else if (/^[0-2]$/.test(ev.key)) {
      var f = st.find[active], i = active;
      grade(st, f, Number(ev.key), ($('note' + i) || {}).value || f.note || '');
      if (active < st.find.length - 1) setActive(active + 1);   // on to this student's next write-up
    }
  });
})();
