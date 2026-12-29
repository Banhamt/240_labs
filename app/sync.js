/* A student's work on one lab: kept in this browser (localStorage) after every change, and sent to MathPoll
   (Apps Script) in small batches with retry. Nothing here ever waits on the network: the page reads and
   writes the local copy, and sending happens in the background.

     var store = LabStore.open({ lab, api, room, onStatus });
     store.id()                    who is signed in on this browser, or null
     store.signIn(last, l4, first) -> Promise of { ok } | { error, needFirst }   (works offline: checked later)
     store.signOut()
     store.state                   { cur, steps: { A1: {...} }, find: { C1: {...} } }
     store.step(id) / store.finding(id)     that step's record (made if missing)
     store.changed(id, urgent)     save now; send soon (urgent = within a couple of seconds)
     store.status()                { kind: 'local' | 'sent' | 'waiting' | 'retry' | 'unchecked' | 'nomatch', at }
*/
(function (root) {
  'use strict';
  var BATCH = 4;            // steps per message
  var EVERY = 15000;        // at most one routine message per 15 s
  var CODE_MAX = 4000, TEXT_MAX = 3000;

  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z]/g, ''); }
  function get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function put(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }

  function open(o) {
    var KEY = o.lab.storage, labId = o.lab.id, api = o.api || '';
    var guided = {}, findings = {};
    o.lab.parts.forEach(function (p) { p.steps.forEach(function (s) { (s.type === 'finding' ? findings : guided)[s.id] = s; }); });

    var id = get(KEY + ':who'), state = null, stateKey = '';
    var inFlight = false, fails = 0, nextTry = 0, lastSend = 0, noMatch = '', stored = true;

    function blank() { return { v: 1, started: Date.now(), cur: '', steps: {}, find: {}, dirty: {}, sentAt: 0 }; }
    function load() {
      stateKey = KEY + ':' + (id ? norm(id.last) + id.l4 : 'nobody');
      state = get(stateKey) || blank();
      state.dirty = state.dirty || {};
      store.state = state;
    }
    function save() { stored = put(stateKey, state); }
    function status() { if (o.onStatus) o.onStatus(store.status()); }

    function post(fn, args, ms) {
      var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, ms || 12000);
      // no headers on purpose: a plain POST needs no permission round-trip before it, and Apps Script answers it
      return fetch(api, { method: 'POST', body: JSON.stringify({ fn: fn, args: args }), signal: ctl.signal })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .finally(function () { clearTimeout(t); });
    }

    // what the sheet gets for one step
    function pack(sid) {
      var s;
      if (guided[sid]) {
        s = state.steps[sid] || {};
        return { d: s.done ? 1 : 0, t: s.tries || 0, s: s.shown ? 1 : 0, c: String(s.code == null ? '' : s.code).slice(0, CODE_MAX),
                 a: { ans: s.ans || [], pick: s.pick == null ? null : s.pick } };
      }
      s = state.find[sid] || {};
      var pts = s.pts || [];
      return { p: pts.filter(Boolean).length, c: String(s.code || '').slice(0, CODE_MAX), w: String(s.writing || '').slice(0, TEXT_MAX),
               a: { g: s.g == null ? null : s.g, v: s.v || [], pts: pts.map(function (x) { return x ? 1 : 0; }) } };
    }
    function patch(ids) {
      var p = { steps: {}, find: {} };
      ids.forEach(function (sid) { if (guided[sid]) p.steps[sid] = pack(sid); else if (findings[sid]) p.find[sid] = pack(sid); });
      return p;
    }

    // what came back from the sheet (work sent earlier, maybe from another computer; the instructor's scores)
    function merge(saved) {
      if (!saved) return;
      Object.keys(saved.steps || {}).forEach(function (sid) {
        if (!guided[sid]) return;
        var r = saved.steps[sid], s = state.steps[sid] || (state.steps[sid] = {});
        var a = r.a || {};
        if (r.d && !s.done) {
          s.done = true; s.ok = true; s.pickOk = true;
          s.ansOk = (guided[sid].ask || []).map(function () { return true; });
          if (r.c) s.code = r.c;
          if (a.ans) s.ans = a.ans;
          if (a.pick != null) s.pick = a.pick;
        } else if (s.code == null && r.c) { s.code = r.c; if (a.ans && !s.ans) s.ans = a.ans; }
        s.tries = Math.max(s.tries || 0, r.t || 0);
        if (r.s) s.shown = true;
      });
      Object.keys(saved.find || {}).forEach(function (sid) {
        if (!findings[sid]) return;
        var r = saved.find[sid], s = state.find[sid] || (state.find[sid] = {}), a = r.a || {};
        if (!s.code && !s.writing) {
          s.code = r.c || ''; s.writing = r.w || '';
          if (a.g != null) s.g = a.g;
          if (a.v) s.v = a.v;
          if (a.pts) s.pts = a.pts.map(Boolean);
        }
        s.tim = r.tim == null ? null : r.tim; s.note = r.note || '';
      });
      save();
    }

    function checkIn() {   // a sign-in that couldn't be checked when it was typed (no connection then)
      inFlight = true;
      return post('labSignIn', [labId, id.room || o.room || '', id.last, id.l4, id.first || '']).then(function (r) {
        inFlight = false; fails = 0;
        if (r.who) { id.who = r.who; id.name = r.name; id.room = r.room; noMatch = ''; put(KEY + ':who', id); merge(r.saved); if (o.onMerge) o.onMerge(); }
        else noMatch = r.error || 'No match.';
        status(); tick();
      }, function () { inFlight = false; failed(); });
    }
    function failed() { fails++; nextTry = Date.now() + Math.min(120000, 10000 * Math.pow(2, fails - 1)); status(); }

    function tick(urgent) {
      if (!api || !id || inFlight || noMatch || Date.now() < nextTry) return;
      if (!id.who) { checkIn(); return; }
      var ids = Object.keys(state.dirty);
      if (!ids.length) return;
      if (!urgent && Date.now() - lastSend < EVERY) return;
      ids = ids.slice(0, BATCH);
      var seen = {}; ids.forEach(function (sid) { seen[sid] = state.dirty[sid]; });
      inFlight = true; lastSend = Date.now();
      var mine = stateKey;
      post('labSave', [labId, id.who, patch(ids)]).then(function (r) {
        inFlight = false;
        if (mine !== stateKey) return;
        if (r && r.error === 'signin') { id.who = null; put(KEY + ':who', id); status(); tick(); return; }   // e.g. moved to another section
        if (!r || !r.ok) { failed(); return; }
        fails = 0;
        ids.forEach(function (sid) { if (state.dirty[sid] === seen[sid]) delete state.dirty[sid]; });
        state.sentAt = Date.now(); save(); status();
        if (Object.keys(state.dirty).length) setTimeout(function () { tick(true); }, 1500);
      }, function () { inFlight = false; failed(); });
    }

    var store = {
      state: null,
      id: function () { return id; },
      hasApi: function () { return !!api; },
      step: function (sid) { return state.steps[sid] || (state.steps[sid] = { tries: 0 }); },
      finding: function (sid) { return state.find[sid] || (state.find[sid] = {}); },
      save: save,
      changed: function (sid, urgent) {
        if (sid) state.dirty[sid] = (state.dirty[sid] || 0) + 1;
        save(); status();
        if (urgent) setTimeout(function () { tick(true); }, 2000);
      },
      status: function () {
        if (!stored) return { kind: 'full' };
        if (!api) return { kind: 'local' };
        if (noMatch) return { kind: 'nomatch', text: noMatch };
        if (id && !id.who) return { kind: 'unchecked' };
        if (state && Object.keys(state.dirty).length) return { kind: fails ? 'retry' : 'waiting', at: state.sentAt };
        return { kind: 'sent', at: state ? state.sentAt : 0 };
      },

      signIn: function (last, l4, first) {
        last = String(last || '').trim(); l4 = String(l4 || '').trim(); first = String(first || '').trim();
        var enter = function (rec, saved) {
          var old = id, oldState = state;
          id = rec; noMatch = ''; put(KEY + ':who', id); load();
          // work typed under a name that was never matched (a typo while offline) follows the corrected name
          if (old && !old.who && oldState && Object.keys(oldState.steps).length && !Object.keys(state.steps).length) {
            state = oldState; store.state = state;
            Object.keys(state.steps).concat(Object.keys(state.find)).forEach(function (sid) { state.dirty[sid] = (state.dirty[sid] || 0) + 1; });
          }
          merge(saved); save(); status();
          return { ok: true };
        };
        if (!api) return Promise.resolve(enter({ last: last, first: first, l4: '', room: o.room || '', name: last, who: null }));
        return post('labSignIn', [labId, o.room || '', last, l4, first], 9000).then(function (r) {
          if (r.who) return enter({ last: last, first: first, l4: l4, room: r.room, name: r.name, who: r.who }, r.saved);
          return { error: r.error || 'No match.', needFirst: !!r.needFirst };
        }, function () {
          // no connection: start anyway; the name is checked when the connection is back
          return Object.assign(enter({ last: last, first: first, l4: l4, room: o.room || '', name: (first + ' ' + last).trim(), who: null }), { offline: true });
        });
      },
      signOut: function () { id = null; noMatch = ''; try { localStorage.removeItem(KEY + ':who'); } catch (e) {} load(); status(); },

      // on opening the page already signed in: fetch what the sheet has (other computers, the instructor's scores)
      refresh: function () {
        if (!api || !id || !id.who) return Promise.resolve(false);
        return post('labMine', [labId, id.who]).then(function (r) {
          if (r && r.error === 'signin') { id.who = null; put(KEY + ':who', id); status(); return false; }
          if (r && r.saved) { merge(r.saved); return true; }
          return false;
        }, function () { return false; });
      },
      retryNow: function () { nextTry = 0; tick(true); },
      flush: function () {   // the page is closing: one last message with everything not yet sent (no answer is read)
        if (!api || !id || !id.who) return;
        var ids = Object.keys(state.dirty);
        if (!ids.length || !navigator.sendBeacon) return;
        try { navigator.sendBeacon(api, JSON.stringify({ fn: 'labSave', args: [labId, id.who, patch(ids)] })); } catch (e) {}
      }
    };
    load();
    setInterval(function () { tick(false); }, 5000);
    root.addEventListener('online', function () { nextTry = 0; tick(true); });
    root.addEventListener('pagehide', function () { store.flush(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') store.flush(); });
    return store;
  }

  root.LabStore = { open: open };
})(window);
