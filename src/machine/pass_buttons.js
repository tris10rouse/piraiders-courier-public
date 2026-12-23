'use strict';
// The delivery pass's buttons (src/machine/pass.js; rows C-008, C-020, C-025): his edits confirmed against the lists,
// each board's button_map and button_check sent, and the views and edits of his Buttons screen.
const jobs = require('../core/jobs.js');
const buttonRule = require('../core/buttons.js');
const buttonStore = require('./buttons.js');
const { createLock } = require('./lock.js');

// applied: src/machine/pass_lists.js; check: the job check; edited(): an edit was saved.
function createButtons({ dir, log, now, applied, getSettings, check, edited }) {
  // Buttons (C-008): one change to buttons.json at a time (the pass and his window); the last views for the window.
  const buttonLock = createLock();
  let buttonViews = [], lastMissing = 0, buttonsProblem = null;
  // buttons.json as it loads: a damaged one is set aside (src/machine/buttons.js), logged, and kept as his window's
  // reason until an edit is saved again.
  async function loadButtonState(nowMs) {
    const got = await buttonStore.loadButtons(dir, nowMs);
    if (got.problem) { buttonsProblem = got.problem; log(got.problem); }
    return got.state;
  }
  async function filesByJob(settings, states) {
    const out = {};
    for (const job of buttonRule.BUTTON_JOBS) {
      const st = states.find(x => x.job === job);
      out[job] = st && st.state === 'ok' ? await buttonStore.realFiles(settings.jobs[job].folder) : null;
    }
    return out;
  }
  async function step(boards, settings, states, w, say, nowMs) {
    return buttonLock(async () => {
      const jobOf = e => jobs.jobFor(e, settings);
      const lists = {};
      for (const b of boards) lists[b.boardKey] = b.doc;
      const r = buttonRule.reconcile(await loadButtonState(nowMs), lists, nowMs);
      let state = r.state, dirty = r.changed;
      if (r.confirmed) log('BUTTON_EDITS_CONFIRMED', r.confirmed);
      if (r.dropped) log('BUTTON_EDITS_DROPPED', r.dropped);
      if (w) {
        for (const b of boards) {
          const bs = state.boards[b.boardKey];
          if (!bs || !bs.unsent) continue;
          const map = buttonRule.buttonMap(b.boardKey, b.doc, bs, jobOf);
          const a = await say(w.buttonMap(map));
          if (a && a.ok) { state = buttonRule.markSent(state, b.boardKey); dirty = true; log('BUTTON_MAP_SENT', map.buttons.length); }
        }
      }
      if (dirty) { try { await buttonStore.saveButtons(dir, state); } catch { log('BUTTONS_SAVE_FAILED'); } }
      const files = await filesByJob(settings, states);
      buttonViews = boards.map(b => buttonRule.boardView(b.boardKey, b.doc, state, jobOf, files));
      const missing = buttonViews.reduce((n, v) => n + buttonRule.missingCount(v), 0);
      if (missing !== lastMissing) log('BUTTON_POINTERS_MISSING', missing);
      lastMissing = missing;
      if (w) {
        let sent = 0;
        for (const v of buttonViews) {
          const a = await say(w.buttonCheck(buttonRule.buttonCheck(v)));
          if (a && a.ok && !a.unchanged) sent++;
        }
        if (sent) log('BUTTON_CHECK_SENT', sent);
      }
    });
  }

  // His edit in the window (C-020 draws it): a button's name, the file it plays (one of the job folder's real files),
  // or a button he made. Saved, then a pass sends the board's button_map. Answers { ok, ref } or { ok: false, code }.
  async function edit(boardKey, change) {
    const { settings, problem } = getSettings();
    if (problem) return { ok: false, code: problem };
    const a = applied[boardKey];
    if (!a) return { ok: false, code: 'BUTTON_NO_LIST' };
    const states = check(settings);
    const r = await buttonLock(async () => {
      const files = await filesByJob(settings, states);
      const t = now();
      const got = buttonRule.edit(await loadButtonState(t), boardKey, a.doc, change, e => jobs.jobFor(e, settings), files, t);
      if (!got.ok) return got;
      await buttonStore.saveButtons(dir, got.state);
      buttonsProblem = null;
      return { ok: true, ref: got.ref };
    }).catch(() => ({ ok: false, code: 'BUTTONS_SAVE_FAILED' }));
    log(r.ok ? 'BUTTON_EDITED' : 'BUTTON_EDIT_REFUSED');
    if (r.ok) edited();
    return r;
  }

  // His Buttons screen (row C-020): each served board's buttons as they are now, with his edits (those a list already
  // carries dropped, as the next pass will), every pointer checked against the folder now, and the real files in each
  // button job's folder (a button's file is picked from these). Nothing is saved or sent here; a damaged buttons.json
  // is set aside as the pass would.
  async function live() {
    const { settings, problem } = getSettings();
    if (problem) return { problem, boards: [], files: {} };
    const states = check(settings);
    return buttonLock(async () => {
      const t = now();
      const files = await filesByJob(settings, states);
      const jobOf = e => jobs.jobFor(e, settings);
      const boards = Object.values(applied);
      const lists = {};
      for (const b of boards) lists[b.boardKey] = b.doc;
      const state = buttonRule.reconcile(await loadButtonState(t), lists, t).state;
      return { problem: null, files, boards: boards.map(b => ({ boardName: b.doc.boardName, ...buttonRule.boardView(b.boardKey, b.doc, state, jobOf, files) })) };
    });
  }

  return { step, edit, live, views: () => buttonViews, problem: () => buttonsProblem };
}

module.exports = { createButtons };
