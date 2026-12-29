/* R for the lab pages: starts webR, loads the survey and the helpers in lab.R, runs code and grades it.
   Used by the student page (lab.js), the teacher page (teacher.js) and the tests (tools/test.js, in node).

     var eng = LabEngine.create({ mod, baseUrl, labR, csv, lab, graphics });
     eng.start()                 -> Promise, resolved when R is ready and `data` is loaded
     eng.run(step, code)         -> { out: [{ err, text }], images: [ImageBitmap], error, warnings, flags, plots }
     eng.check(step)             -> { miss: [...], answers: [...], hints: [...] }   (a guided step, after run)
     eng.finding(step, code)     -> { graph, labels, isNew, vars, reused, fn }      (a Part C step, after run)
     eng.restart()               -> throws R away and starts it again (the only way to stop running code)

   mod is the webR module (webr.mjs). R runs on the PostMessage channel, which needs no special headers
   from the web host; the price is that running code can't be interrupted, hence restart(). */
(function (root) {
  'use strict';

  // the graph is drawn large and its text scaled up to match (webR's own pointsize option squeezes legend lines together)
  var PLOT = { width: 960, height: 640, zoom: 1.5 };

  // An R list or vector, as webR's toJs() gives it, into plain JS: lists become objects, vectors arrays.
  function plain(o) {
    if (!o || typeof o !== 'object' || !('type' in o)) return o;
    if (o.type === 'null') return [];
    if (o.type === 'list') {
      var out = o.names ? {} : [];
      o.values.forEach(function (v, i) { out[o.names ? o.names[i] : i] = plain(v); });
      return out;
    }
    return o.values;
  }

  // every step of a lab, in order
  function steps(lab) { return [].concat.apply([], lab.parts.map(function (p) { return p.steps; })); }

  // survey columns that the guided steps graph (their solutions call a plot function): Part C must use others
  function graphed(lab, columns) {
    var code = steps(lab).filter(function (s) { return s.plot; }).map(function (s) { return (s.before || '') + '\n' + s.solution; }).join('\n');
    return columns.filter(function (c) { return new RegExp('(^|[^\\w.])' + c + '(?![\\w.])').test(code); });
  }

  function create(o) {
    var webR = null, shelter = null, ready = null, columns = [], busy = false;

    function boot() {
      var opts = { channelType: o.channel === undefined ? o.mod.ChannelType.PostMessage : o.channel };
      if (o.baseUrl) opts.baseUrl = o.baseUrl;
      webR = new o.mod.WebR(opts);
      var mine = webR;
      return webR.init()
        .then(function () { return webR.FS.writeFile('/home/web_user/' + o.lab.data.as, o.csv); })
        .then(function () { return webR.evalRVoid('setwd("/home/web_user")\n' + o.labR); })
        .then(function () { return new webR.Shelter(); })
        .then(function (s) { shelter = s; return webR.evalRString('.lab_load(read)', { env: { read: o.lab.data.read } }); })
        .then(function (names) { if (mine !== webR) throw new Error('restarted'); columns = names.split('\t'); return columns; });
    }

    // Call one helper. args become R variables; the answer comes back as plain JS.
    function call(expr, args, graphics) {
      var cap;
      return shelter.captureR(expr, { env: args || {}, withAutoprint: false, captureStreams: true, captureConditions: false,
                                      captureGraphics: graphics && o.graphics !== false ? { width: PLOT.width, height: PLOT.height } : false })
        .then(function (c) { cap = c; return c.result.toJs(); })
        .then(function (js) {
          var res = { value: plain(js), out: cap.output.map(function (x) { return { err: x.type === 'stderr', text: String(x.data) }; }), images: cap.images || [] };
          return shelter.purge().then(function () { return res; });
        });
    }
    function once(fn) {   // one call into R at a time
      if (busy) return Promise.reject(new Error('R is busy'));
      busy = true;
      var mine = webR;
      return fn().then(function (v) { if (mine === webR) busy = false; return v; },
                       function (e) { if (mine === webR) busy = false; throw e; });
    }
    var chr = function (a) { return (a || []).map(String); };
    var vec = function (a) { return a.length ? a : ['']; };   // webR can't pass an empty list of words; lab.R drops the ''

    var eng = {
      steps: function () { return steps(o.lab); },
      columns: function () { return columns; },
      graphed: function () { return graphed(o.lab, columns); },
      busy: function () { return busy; },
      start: function () { return ready || (ready = boot()); },

      run: function (step, code) {
        return once(function () {
          return call('.lab_run(code, before, zoom)', { code: code, before: step.before || '', zoom: o.graphics === false ? 1 : PLOT.zoom || 1 }, true).then(function (r) {
            var v = r.value;
            return { out: r.out, images: r.images, error: (v.error || [''])[0], warnings: chr(v.warnings), flags: chr(v.flags), plots: chr(v.plots) };
          });
        });
      },

      check: function (step) {
        var asks = step.ask || [], hints = [].concat.apply([], asks.map(function (a) { return a.hints || []; }));
        return once(function () {
          return call('.lab_solve(id, before, solution, answers, hints)', {
            id: step.id, before: step.before || '', solution: step.solution,
            answers: vec(asks.map(function (a) { return a.answer; })), hints: vec(hints.map(function (h) { return h.value; }))
          }, true).then(function (r) {
            r.images.forEach(function (im) { if (im.close) im.close(); });   // the solution's graph is never shown
            var nums = r.value || [];
            return call('.lab_check(id, fn, labels, data)', {
              id: step.id, fn: step.plot ? step.plot.fn : '', labels: vec(step.plot ? step.plot.labels || [] : []),
              data: !(step.plot && step.plot.data === false)
            }).then(function (c) {
              return { miss: chr(c.value), answers: nums.slice(0, asks.length), hints: nums.slice(asks.length) };
            });
          });
        });
      },

      finding: function (step, code) {
        var used = graphed(o.lab, columns);
        return once(function () {
          return call('.lab_finding(code, fns, used)', { code: code, fns: step.fns, used: vec(used) }).then(function (r) {
            var v = r.value;
            return { graph: !!v.graph[0], labels: !!v.labels[0], isNew: !!v['new'][0], vars: chr(v.vars), reused: chr(v.reused), fn: (v.fn || [''])[0] };
          });
        });
      },

      restart: function () {
        var old = webR;
        webR = null; shelter = null; ready = null; busy = false;
        try { if (old) old.close(); } catch (e) {}
        return eng.start();
      },
      close: function () { try { if (webR) webR.close(); } catch (e) {} webR = null; ready = null; }
    };
    return eng;
  }

  /* Checking a typed number against R's answer: right if it is the answer rounded to 1 decimal place
     or better. Returns { ok } or { ok: false, why } (why = "blank", "nan", "proportion", or a hint's index). */
  function judge(typed, answer, hintValues, unit) {
    var t = String(typed == null ? '' : typed).replace(/[,%\s]/g, '');
    if (!t) return { ok: false, why: 'blank' };
    var x = Number(t);
    if (!isFinite(x)) return { ok: false, why: 'nan' };
    var near = function (v) { return typeof v === 'number' && isFinite(v) && Math.abs(x - v) <= 0.05 + 1e-9; };
    if (near(answer)) return { ok: true };
    for (var i = 0; i < (hintValues || []).length; i++) if (near(hintValues[i])) return { ok: false, why: i };
    if (unit === '%' && Math.abs(x * 100 - answer) <= 0.5 + 1e-9) return { ok: false, why: 'proportion' };
    return { ok: false };
  }

  /* Friendly messages for common mistakes. hints = the list in labs/hints.json; r = the result of run().
     Returns the first message that fits, or ''. */
  function advise(hints, r, columns) {
    for (var i = 0; i < hints.length; i++) {
      var h = hints[i], m = null;
      if (h.flag) { if (!r.error && r.flags.indexOf(h.flag) >= 0) m = []; }
      else if (r.error) m = new RegExp(h.match).exec(r.error);
      if (!m) continue;
      if (h.column !== undefined && (columns.indexOf(m[1]) >= 0) !== h.column) continue;
      return h.message.replace(/\$(\d)/g, function (_, k) { return (h.lower ? String(m[k] || '').toLowerCase() : m[k]) || ''; });
    }
    return '';
  }

  /* What to tell the student about the first thing check() found missing. A step's own "miss" wording wins. */
  var FN = { barplot: 'a bar graph, with `barplot()`', hist: 'a histogram, with `hist()`', boxplot: 'a boxplot, with `boxplot()`' };
  var LABEL = {
    main: 'Add a title: type it between the quotes after `main =`.',
    xlab: 'Add an x-axis label: type it between the quotes after `xlab =`.',
    ylab: 'Add a y-axis label: type it between the quotes after `ylab =`.'
  };
  function explain(step, miss) {
    var m = miss[0], own = step.miss || {};
    if (!m) return '';
    if (own[m]) return own[m];
    if (m === 'value') return 'The code ran, but its result isn\u2019t what this step asks for. Read the step again, or press Start over.';
    if (m === 'plot') return 'Your code needs to make ' + FN[step.plot.fn] + '.';
    if (m === 'data') return 'The graph should show the same data as the starter code. Press Start over to get it back.';
    return LABEL[m] || '';
  }

  root.LabEngine = { explain: explain, create: create, judge: judge, advise: advise, steps: steps, graphed: graphed, plain: plain, PLOT: PLOT };
})(typeof window !== 'undefined' ? window : globalThis);
