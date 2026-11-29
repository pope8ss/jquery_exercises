/* Fishbowl: a pass-and-play party game.
 * Plain JavaScript, no build step. Runs in the browser and inside the
 * Capacitor iOS / Android shells. */
(function () {
  'use strict';

  var STORE_KEY = 'fishbowl.game.v1';
  var PREFS_KEY = 'fishbowl.prefs.v1';
  var RING = 276.46; // 2 * PI * r(44)

  var ROUNDS = {
    1: { title: 'Describe It', short: 'Describe it', icon: '🗣️',
         rule: 'Say anything you want to get your team to guess the word. Just don’t say the word itself.' },
    2: { title: 'Act It Out', short: 'Act it out, no talking', icon: '🎭',
         rule: 'No talking at all. Act out the word like charades. Sounds and pointing at words are off limits.' },
    3: { title: 'One Word', short: 'One word only', icon: '☝️',
         rule: 'You can say exactly one word as your clue. Obviously not the word itself.' }
  };

  var DEFAULT_PREFS = { teams: ['Sharks', 'Octopi'], time: 60, words: 3, skip: true, mode: 'empty' };

  /* ---------- helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function norm(w) { return w.trim().replace(/\s+/g, ' ').toLowerCase(); }
  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  function drop(key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } }
  function uid() { return Math.random().toString(36).slice(2, 9); }

  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 1800);
  }

  /* ---------- native bridges (safe in a plain browser) ---------- */
  var Cap = window.Capacitor;
  function plugin(name) {
    if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return null;
    return (Cap.Plugins && Cap.Plugins[name]) || null;
  }
  function buzz(kind) {
    var H = plugin('Haptics');
    try {
      if (H) {
        if (kind === 'end') H.notification({ type: 'WARNING' });
        else H.impact({ style: kind === 'got' ? 'MEDIUM' : 'LIGHT' });
      } else if (navigator.vibrate) {
        navigator.vibrate(kind === 'end' ? [200, 80, 200] : kind === 'got' ? 30 : 12);
      }
    } catch (e) { /* no haptics */ }
  }

  var audioCtx;
  function tone(freq, dur, vol) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(vol || 0.15, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + dur);
    } catch (e) { /* no audio */ }
  }
  function sfxGot() { tone(880, 0.12); setTimeout(function () { tone(1320, 0.14); }, 70); }
  function sfxTick() { tone(660, 0.08, 0.1); }
  function sfxEnd() { tone(220, 0.6, 0.25); setTimeout(function () { tone(165, 0.7, 0.25); }, 180); }

  var wakeLock = null;
  function keepAwake() {
    try {
      if ('wakeLock' in navigator && !wakeLock && document.visibilityState === 'visible') {
        navigator.wakeLock.request('screen').then(function (l) {
          wakeLock = l;
          l.addEventListener('release', function () { wakeLock = null; });
        }).catch(function () {});
      }
    } catch (e) { /* unsupported */ }
  }

  /* ---------- state ---------- */
  var prefs = Object.assign({}, DEFAULT_PREFS, load(PREFS_KEY) || {});
  var S = null;           // the game in progress
  var editing = null;     // { id|null, team }
  var timerId = null;
  var scoresReturn = null; // screen to return to from the scoreboard

  function newGame() {
    return {
      phase: 'teams',
      teams: prefs.teams.slice(),
      settings: { time: prefs.time, words: prefs.words, skip: prefs.skip, mode: prefs.mode },
      players: [],
      round: 1,
      bowl: [],
      team: 0,
      nextPlayer: [0, 0],
      turnsThisRound: [0, 0],
      scores: { 1: [[], []], 2: [[], []], 3: [[], []] },
      turn: null
    };
  }
  function persist() { if (S) save(STORE_KEY, S); }

  function teamPlayers(t) { return S.players.filter(function (p) { return p.team === t; }); }
  function allWords() {
    var out = [];
    S.players.forEach(function (p) { p.words.forEach(function (w) { out.push(w); }); });
    return out;
  }
  function teamTotal(t) { return S.scores[1][t].length + S.scores[2][t].length + S.scores[3][t].length; }

  /* ---------- navigation ---------- */
  var current = null;
  function show(name) {
    document.querySelectorAll('.screen').forEach(function (s) { s.classList.remove('active'); });
    $('screen-' + name).classList.add('active');
    current = name;
    var sc = $('screen-' + name).querySelector('.scroll');
    if (sc) sc.scrollTop = 0;
  }
  function overlay(id, on) { $(id).classList.toggle('hidden', !on); }

  // In-app confirmation (native dialogs are blocked in some web views).
  var pendingConfirm = null;
  function ask(msg, okLabel, fn) {
    $('confirm-msg').textContent = msg;
    $('confirm-ok').textContent = okLabel;
    pendingConfirm = fn;
    overlay('overlay-confirm', true);
  }

  function applyTeamNames() {
    var a = S ? S.teams[0] : prefs.teams[0], b = S ? S.teams[1] : prefs.teams[1];
    document.querySelectorAll('.team-a-label').forEach(function (el) { el.textContent = a; });
    document.querySelectorAll('.team-b-label').forEach(function (el) { el.textContent = b; });
  }

  function scoreline(el) {
    el.innerHTML =
      '<div class="a"><b>' + teamTotal(0) + '</b><span>' + esc(S.teams[0]) + '</span></div>' +
      '<div class="b"><b>' + teamTotal(1) + '</b><span>' + esc(S.teams[1]) + '</span></div>';
  }

  /* ---------- home ---------- */
  function renderHome() {
    var saved = load(STORE_KEY);
    $('btn-resume').classList.toggle('hidden', !(saved && saved.phase && saved.phase !== 'teams'));
    show('home');
  }

  /* ---------- setup: teams ---------- */
  function renderTeams() {
    $('team-a-name').value = S.teams[0];
    $('team-b-name').value = S.teams[1];
    $('time-val').textContent = S.settings.time + 's';
    $('words-val').textContent = S.settings.words;
    $('allow-skip').checked = S.settings.skip;
    renderMode();
    show('teams');
  }
  function renderMode() {
    var empty = S.settings.mode === 'empty';
    var segs = document.querySelectorAll('.seg button');
    segs[0].classList.toggle('on', empty); segs[0].setAttribute('aria-checked', empty);
    segs[1].classList.toggle('on', !empty); segs[1].setAttribute('aria-checked', !empty);
    $('round-mode-desc').textContent = empty
      ? 'Teams keep alternating turns until the bowl is empty'
      : 'Each team gets one turn per round, then the round ends';
  }
  function readTeams() {
    S.teams[0] = $('team-a-name').value.trim() || 'Team 1';
    S.teams[1] = $('team-b-name').value.trim() || 'Team 2';
    if (S.teams[0].toLowerCase() === S.teams[1].toLowerCase()) S.teams[1] += ' 2';
    S.settings.skip = $('allow-skip').checked;
    prefs = { teams: S.teams.slice(), time: S.settings.time, words: S.settings.words, skip: S.settings.skip, mode: S.settings.mode };
    save(PREFS_KEY, prefs);
  }

  /* ---------- setup: players ---------- */
  function renderPlayers() {
    applyTeamNames();
    [0, 1].forEach(function (t) {
      var list = $(t === 0 ? 'list-a' : 'list-b');
      var ps = teamPlayers(t);
      list.innerHTML = ps.length ? ps.map(function (p) {
        return '<li><span>' + esc(p.name) + '</span><button data-action="edit-player" data-id="' + p.id + '">Edit</button></li>';
      }).join('') : '<li class="empty">No players yet</li>';
    });
    var n = allWords().length;
    $('bowl-count').textContent = n + (n === 1 ? ' word' : ' words');
    $('bowl-fill').style.height = Math.min(100, n * 4) + '%';
    var a = teamPlayers(0).length, b = teamPlayers(1).length;
    var ok = a >= 2 && b >= 2;
    $('btn-start').disabled = !ok;
    $('players-hint').textContent = ok
      ? 'Ready when you are. Keep adding players if more people are joining.'
      : 'Each team needs at least 2 players (one gives clues, the others guess).';
    S.phase = 'players';
    persist();
    show('players');
  }

  function openAdd(id) {
    var p = id ? S.players.find(function (x) { return x.id === id; }) : null;
    var a = teamPlayers(0).length, b = teamPlayers(1).length;
    editing = { id: p ? p.id : null, team: p ? p.team : (a <= b ? 0 : 1) };
    $('add-title').textContent = p ? 'Edit Player' : 'New Player';
    var form = uid(); // fresh field names each time so the browser can't refill old entries
    var nameEl = $('player-name');
    nameEl.setAttribute('name', 'n-' + form);
    var html = '';
    for (var i = 0; i < S.settings.words; i++) {
      html += '<div class="word-row"><span class="num">' + (i + 1) + '</span>' +
        '<input type="text" id="w-' + form + '-' + i + '" name="w-' + form + '-' + i + '" maxlength="40" ' +
        'autocomplete="off" autocorrect="off" autocapitalize="words" spellcheck="false" ' +
        'placeholder="Person, place, or thing"></div>';
    }
    if (p) html += '<button class="btn btn-ghost danger small-btn" data-action="remove-player">Remove Player</button>';
    $('word-inputs').innerHTML = html;
    var fill = function () {
      nameEl.value = p ? p.name : '';
      document.querySelectorAll('#word-inputs input').forEach(function (el, i) {
        el.value = p && p.words[i] ? p.words[i] : '';
      });
    };
    fill();
    // Some mobile browsers restore earlier values after render; clear again once it settles.
    addTyped = false;
    var refill = function () { if (!addTyped) fill(); };
    if (!p) { setTimeout(refill, 0); setTimeout(refill, 120); }
    $('add-error').classList.add('hidden');
    renderPick();
    show('add');
    setTimeout(function () { if (!p) $('player-name').focus(); }, 250);
  }
  function renderPick() {
    document.querySelector('.pick-a').classList.toggle('on', editing.team === 0);
    document.querySelector('.pick-b').classList.toggle('on', editing.team === 1);
  }
  var addTyped = false;
  $('screen-add').addEventListener('input', function () { addTyped = true; });
  function clearAddForm() {
    $('player-name').value = '';
    $('word-inputs').innerHTML = '';
  }
  function addError(msg) { var e = $('add-error'); e.textContent = msg; e.classList.remove('hidden'); }
  function savePlayer() {
    var name = $('player-name').value.trim();
    var words = Array.prototype.map.call(document.querySelectorAll('#word-inputs input'), function (i) {
      return i.value.trim().replace(/\s+/g, ' ');
    });
    if (!name) return addError('Enter your name.');
    var dupName = S.players.some(function (p) { return p.id !== editing.id && norm(p.name) === norm(name); });
    if (dupName) return addError('Someone already has that name. Add an initial.');
    if (words.some(function (w) { return !w; })) return addError('Fill in all ' + S.settings.words + ' words.');
    var seen = {};
    for (var i = 0; i < words.length; i++) {
      if (seen[norm(words[i])]) return addError('You used the same word twice.');
      seen[norm(words[i])] = true;
    }
    var others = {};
    S.players.forEach(function (p) {
      if (p.id !== editing.id) p.words.forEach(function (w) { others[norm(w)] = true; });
    });
    if (words.some(function (w) { return others[norm(w)]; })) {
      return addError('One of those is already in the bowl. Pick something else.');
    }
    if (editing.id) {
      var p = S.players.find(function (x) { return x.id === editing.id; });
      p.name = name; p.team = editing.team; p.words = words;
    } else {
      S.players.push({ id: uid(), name: name, team: editing.team, words: words });
    }
    document.activeElement && document.activeElement.blur && document.activeElement.blur();
    clearAddForm();
    toast(editing.id ? 'Saved' : 'Words dropped in the bowl! Pass the phone on.');
    editing = null;
    renderPlayers();
  }
  function shuffleTeams() {
    if (S.players.length < 2) return toast('Add a few players first');
    shuffle(S.players);
    S.players.forEach(function (p, i) { p.team = i % 2; });
    toast('Teams shuffled');
    renderPlayers();
  }

  /* ---------- rounds ---------- */
  function startGame() {
    S.round = 1;
    S.team = Math.random() < 0.5 ? 0 : 1;
    S.nextPlayer = [0, 0];
    S.scores = { 1: [[], []], 2: [[], []], 3: [[], []] };
    keepAwake();
    showRoundIntro();
  }
  function showRoundIntro() {
    var r = ROUNDS[S.round];
    S.phase = 'round';
    $('round-badge').textContent = 'Round ' + S.round + ' of 3';
    $('round-title').textContent = r.title;
    $('round-rule').textContent = r.rule;
    $('round-icon').textContent = r.icon;
    var sl = $('round-scoreline');
    if (S.round > 1) { sl.classList.remove('hidden'); scoreline(sl); } else sl.classList.add('hidden');
    persist();
    show('round');
  }
  function beginRound() {
    S.bowl = shuffle(allWords());
    S.turnsThisRound = [0, 0];
    if (S.settings.mode === 'one' && S.round > 1) {
      // Rotate who goes first each round so nobody always gets the full bowl.
      S.team = (S.firstTeam + S.round - 1) % 2;
    }
    if (S.round === 1) S.firstTeam = S.team;
    showPass();
  }

  function currentPlayer() {
    var ps = teamPlayers(S.team);
    return ps[S.nextPlayer[S.team] % ps.length];
  }
  function showPass() {
    var p = currentPlayer();
    S.phase = 'pass';
    $('pass-round').textContent = 'Round ' + S.round + ': ' + ROUNDS[S.round].title;
    $('pass-left').textContent = S.bowl.length + ' left';
    $('pass-name').textContent = p.name;
    var chip = $('pass-team');
    chip.textContent = S.teams[S.team];
    chip.className = 'team-chip ' + (S.team === 0 ? 'a' : 'b');
    $('pass-rule').textContent = ROUNDS[S.round].rule;
    $('pass-carry').textContent = 'Only ' + p.name + ' should look at the screen.';
    scoreline($('pass-scoreline'));
    persist();
    show('pass');
  }

  /* ---------- turn ---------- */
  function startTurn() {
    var p = currentPlayer();
    S.turn = {
      team: S.team, playerId: p.id, got: [], current: null,
      remaining: S.settings.time * 1000, endsAt: 0, paused: false, lastSec: S.settings.time
    };
    S.nextPlayer[S.team]++;
    S.turnsThisRound[S.team]++;
    S.phase = 'turn';
    keepAwake();
    draw(false);
    renderTurnChrome();
    show('turn');
    runTimer();
  }
  function renderTurnChrome() {
    var scr = $('screen-turn');
    scr.classList.toggle('team-a-turn', S.turn.team === 0);
    scr.classList.toggle('team-b-turn', S.turn.team === 1);
    $('turn-round').textContent = 'R' + S.round + ' · ' + S.teams[S.turn.team];
    $('turn-rule').textContent = ROUNDS[S.round].short;
    $('btn-skip').classList.toggle('hidden', !S.settings.skip);
    document.querySelector('.turn-foot').classList.toggle('no-skip', !S.settings.skip);
    updateTurnStats();
    paintWord('pop');
    paintTimer(S.turn.remaining);
  }
  function updateTurnStats() {
    $('turn-got').textContent = S.turn.got.length;
    $('turn-left').textContent = (S.bowl.length + (S.turn.current ? 1 : 0)) + ' left';
  }
  function paintWord(anim) {
    var card = $('word-card');
    $('word-text').textContent = S.turn.current || '';
    card.classList.remove('pop', 'skipped');
    void card.offsetWidth;
    if (anim) card.classList.add(anim);
  }
  function draw(avoidPrev) {
    var prev = S.turn.current;
    if (!S.bowl.length) { S.turn.current = null; return; }
    var idx = Math.floor(Math.random() * S.bowl.length);
    if (avoidPrev && S.bowl.length > 1 && S.bowl[idx] === prev) idx = (idx + 1) % S.bowl.length;
    S.turn.current = S.bowl.splice(idx, 1)[0];
  }

  function runTimer() {
    stopTimer();
    S.turn.endsAt = Date.now() + S.turn.remaining;
    S.turn.paused = false;
    timerId = setInterval(tick, 200);
    tick();
  }
  function stopTimer() { if (timerId) { clearInterval(timerId); timerId = null; } }
  function tick() {
    var left = Math.max(0, S.turn.endsAt - Date.now());
    S.turn.remaining = left;
    paintTimer(left);
    var sec = Math.ceil(left / 1000);
    if (sec !== S.turn.lastSec) {
      S.turn.lastSec = sec;
      if (sec <= 5 && sec > 0) sfxTick();
      persist();
    }
    if (left <= 0) endTurn('time');
  }
  function paintTimer(ms) {
    var total = S.settings.time * 1000;
    var sec = Math.ceil(ms / 1000);
    $('timer-num').textContent = sec;
    $('timer-prog').style.strokeDashoffset = RING * (1 - ms / total);
    $('timer').classList.toggle('low', sec <= 10);
  }
  function pauseTurn() {
    if (!S || S.phase !== 'turn' || S.turn.paused) return;
    stopTimer();
    S.turn.remaining = Math.max(0, S.turn.endsAt - Date.now());
    S.turn.paused = true;
    persist();
    overlay('overlay-pause', true);
  }
  function resumeTurn() {
    overlay('overlay-pause', false);
    runTimer();
  }

  function gotIt() {
    if (!S.turn || !S.turn.current) return;
    S.turn.got.push(S.turn.current);
    buzz('got'); sfxGot();
    draw(false);
    if (!S.turn.current) return endTurn('empty');
    updateTurnStats();
    paintWord('pop');
    persist();
  }
  function skip() {
    if (!S.turn || !S.turn.current) return;
    if (!S.bowl.length) return toast('Last word in the bowl!');
    var w = S.turn.current;
    draw(true);
    S.bowl.push(w);
    buzz('skip');
    updateTurnStats();
    paintWord('skipped');
    persist();
  }

  function endTurn(reason) {
    stopTimer();
    overlay('overlay-pause', false);
    if (S.turn.current) { S.bowl.push(S.turn.current); shuffle(S.bowl); S.turn.current = null; }
    S.turn.reason = reason;
    S.turn.undone = [];
    S.phase = 'summary';
    if (reason === 'time') { buzz('end'); sfxEnd(); }
    persist();
    renderSummary();
  }

  /* ---------- turn summary ---------- */
  function renderSummary() {
    var t = S.turn;
    var kept = t.got.length - t.undone.length;
    $('sum-title').textContent = t.reason === 'empty' ? 'Bowl Empty!' : t.reason === 'early' ? 'Turn Over' : 'Time’s Up!';
    $('sum-count').textContent = kept;
    $('sum-team').textContent = (kept === 1 ? 'word' : 'words') + ' for ' + S.teams[t.team];
    $('sum-team').style.color = t.team === 0 ? 'var(--team-a)' : 'var(--team-b)';
    $('sum-list').innerHTML = t.got.length ? t.got.map(function (w, i) {
      var off = t.undone.indexOf(i) !== -1;
      return '<li><button data-action="toggle-got" data-i="' + i + '" class="' + (off ? 'undone' : '') + '">' + esc(w) + '</button></li>';
    }).join('') : '<li class="none">No words this time. Shake it off!</li>';
    // Preview the scoreline as if this turn were committed.
    var tmp = S.scores[S.round][t.team];
    S.scores[S.round][t.team] = tmp.concat(t.got.filter(function (_, i) { return t.undone.indexOf(i) === -1; }));
    scoreline($('sum-scoreline'));
    S.scores[S.round][t.team] = tmp;
    $('btn-after-summary').textContent = nextLabel();
    show('summary');
  }
  function bowlAfterCommit() { return S.bowl.length + S.turn.undone.length; }
  function roundWillEnd() {
    if (bowlAfterCommit() === 0) return true;
    return S.settings.mode === 'one' && S.turnsThisRound[0] >= 1 && S.turnsThisRound[1] >= 1;
  }
  function nextLabel() {
    if (!roundWillEnd()) return 'Next: ' + S.teams[1 - S.turn.team];
    return S.round === 3 ? 'See Final Scores' : 'See Round ' + S.round + ' Results';
  }
  function toggleGot(i) {
    var u = S.turn.undone, k = u.indexOf(i);
    if (k === -1) u.push(i); else u.splice(k, 1);
    persist();
    renderSummary();
  }
  function afterSummary() {
    var t = S.turn;
    t.got.forEach(function (w, i) {
      if (t.undone.indexOf(i) === -1) S.scores[S.round][t.team].push(w);
      else S.bowl.push(w);
    });
    shuffle(S.bowl);
    var ended = roundWillEnd();
    S.team = 1 - t.team;
    S.turn = null;
    if (ended) {
      S.phase = S.round === 3 ? 'over' : 'roundover';
      persist();
      renderScores();
    } else {
      showPass();
    }
  }

  /* ---------- scoreboard ---------- */
  function renderScores(fromMenu) {
    var over = S.phase === 'over';
    var title = fromMenu ? 'Scoreboard' : over ? 'Final Scores' : 'Round ' + S.round + ' Over';
    $('scores-title').textContent = title;

    var win = $('scores-winner');
    if (over) {
      var a = teamTotal(0), b = teamTotal(1);
      win.innerHTML = a === b
        ? '<div class="trophy">🤝</div><h1>It’s a Tie!</h1><p>' + a + ' words each</p>'
        : '<div class="trophy">🏆</div><h1>' + esc(S.teams[a > b ? 0 : 1]) + ' Win!</h1><p>' + Math.max(a, b) + ' to ' + Math.min(a, b) + '</p>';
      win.classList.remove('hidden');
    } else win.classList.add('hidden');

    var rows = '<tr><th>Team</th><th>R1</th><th>R2</th><th>R3</th><th>Total</th></tr>';
    [0, 1].forEach(function (t) {
      rows += '<tr class="' + (t ? 'b' : 'a') + '"><td>' + esc(S.teams[t]) + '</td>';
      for (var r = 1; r <= 3; r++) {
        var played = r < S.round || (r === S.round && (S.phase === 'roundover' || over || S.scores[r][t].length));
        rows += '<td>' + (played ? S.scores[r][t].length : '–') + '</td>';
      }
      rows += '<td>' + teamTotal(t) + '</td></tr>';
    });
    $('score-table').innerHTML = rows;

    var words = '';
    for (var r = 1; r <= 3; r++) {
      [0, 1].forEach(function (t) {
        var list = S.scores[r][t];
        if (!list.length) return;
        words += '<div class="words-block ' + (t ? 'b' : 'a') + '"><h4>Round ' + r + ' · ' + esc(S.teams[t]) +
          ' (' + list.length + ')</h4><p>' + list.map(esc).join(', ') + '</p></div>';
      });
    }
    $('score-words').innerHTML = words;

    var foot = $('scores-foot');
    if (fromMenu) {
      foot.innerHTML = '<button class="btn btn-primary" data-action="scores-back">Back to Game</button>';
    } else if (over) {
      foot.innerHTML = '<button class="btn btn-primary" data-action="rematch">Rematch (Same Words)</button>' +
        '<button class="btn btn-ghost" data-action="replay-new">New Words, Same Players</button>' +
        '<button class="btn btn-ghost" data-action="finish">Done</button>';
    } else {
      var leftover = S.bowl.length;
      foot.innerHTML = (leftover ? '<p class="muted small center" style="margin:0">' + leftover + ' word' + (leftover === 1 ? ' was' : 's were') +
        ' not guessed this round. All words go back in the bowl.</p>' : '') +
        '<button class="btn btn-primary" data-action="next-round">Start Round ' + (S.round + 1) + '</button>';
    }
    show('scores');
  }

  /* ---------- resume ---------- */
  function resume() {
    S = load(STORE_KEY);
    if (!S) return renderHome();
    applyTeamNames();
    keepAwake();
    switch (S.phase) {
      case 'players': return renderPlayers();
      case 'round': return showRoundIntro();
      case 'pass': return showPass();
      case 'turn':
        renderTurnChrome();
        show('turn');
        S.turn.paused = true;
        overlay('overlay-pause', true);
        return;
      case 'summary': return renderSummary();
      case 'roundover': case 'over': return renderScores();
      default: return renderTeams();
    }
  }

  /* ---------- actions ---------- */
  var actions = {
    'new-game': function () {
      var saved = load(STORE_KEY);
      var go = function () { drop(STORE_KEY); S = newGame(); renderTeams(); };
      if (saved && saved.phase && saved.phase !== 'teams') return ask('Start a new game? The game in progress will be lost.', 'Start Over', go);
      go();
    },
    'resume': resume,
    'show-rules': function () { show('rules'); },
    'back-home': function () { renderHome(); },
    'time-dec': function () { S.settings.time = Math.max(20, S.settings.time - 10); $('time-val').textContent = S.settings.time + 's'; },
    'time-inc': function () { S.settings.time = Math.min(180, S.settings.time + 10); $('time-val').textContent = S.settings.time + 's'; },
    'words-dec': function () { S.settings.words = Math.max(1, S.settings.words - 1); $('words-val').textContent = S.settings.words; },
    'words-inc': function () { S.settings.words = Math.min(5, S.settings.words + 1); $('words-val').textContent = S.settings.words; },
    'mode-empty': function () { S.settings.mode = 'empty'; renderMode(); },
    'mode-one': function () { S.settings.mode = 'one'; renderMode(); },
    'to-players': function () {
      readTeams();
      var n = S.settings.words;
      if (S.players.some(function (p) { return p.words.length !== n; })) {
        S.players.forEach(function (p) { p.words = p.words.slice(0, n); });
        if (S.players.some(function (p) { return p.words.length < n; })) toast('Players with too few words need to edit theirs');
      }
      renderPlayers();
    },
    'to-teams': function () { renderTeams(); },
    'add-player': function () { openAdd(null); },
    'edit-player': function (el) { openAdd(el.getAttribute('data-id')); },
    'cancel-add': function () { editing = null; clearAddForm(); renderPlayers(); },
    'pick-a': function () { editing.team = 0; renderPick(); },
    'pick-b': function () { editing.team = 1; renderPick(); },
    'save-player': savePlayer,
    'remove-player': function () {
      ask('Remove this player and their words?', 'Remove', function () {
        S.players = S.players.filter(function (p) { return p.id !== editing.id; });
        editing = null;
        clearAddForm();
        renderPlayers();
      });
    },
    'shuffle-teams': shuffleTeams,
    'start-game': function () {
      var short = S.players.filter(function (p) { return p.words.length < S.settings.words; });
      if (short.length) return toast(short[0].name + ' needs to finish their words');
      startGame();
    },
    'round-go': beginRound,
    'start-turn': startTurn,
    'got': gotIt,
    'skip': skip,
    'pause': pauseTurn,
    'resume-turn': resumeTurn,
    'end-turn-early': function () { endTurn('early'); },
    'toggle-got': function (el) { toggleGot(+el.getAttribute('data-i')); },
    'after-summary': afterSummary,
    'next-round': function () { S.round++; showRoundIntro(); },
    'menu': function () { overlay('overlay-menu', true); },
    'close-menu': function () { overlay('overlay-menu', false); },
    'show-scores': function () { overlay('overlay-menu', false); scoresReturn = current; renderScores(true); },
    'scores-back': function () { show(scoresReturn || 'pass'); },
    'quit': function () {
      overlay('overlay-menu', false);
      ask('Quit this game? Scores will be lost.', 'Quit Game', function () {
        stopTimer();
        drop(STORE_KEY);
        S = null;
        renderHome();
      });
    },
    'rematch': function () { startGame(); },
    'replay-new': function () {
      S.players.forEach(function (p) { p.words = []; });
      S.scores = { 1: [[], []], 2: [[], []], 3: [[], []] };
      S.round = 1;
      toast('Everyone enter new words');
      renderPlayers();
      $('btn-start').disabled = true;
    },
    'confirm-ok': function () {
      var fn = pendingConfirm; pendingConfirm = null;
      overlay('overlay-confirm', false);
      if (fn) fn();
    },
    'confirm-cancel': function () { pendingConfirm = null; overlay('overlay-confirm', false); },
    'finish': function () { drop(STORE_KEY); S = null; renderHome(); }
  };

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    var fn = actions[el.getAttribute('data-action')];
    if (fn) { e.preventDefault(); fn(el); }
  });

  // Enter moves to the next field on the add-player screen.
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || current !== 'add') return;
    var inputs = Array.prototype.slice.call(document.querySelectorAll('#screen-add input'));
    var i = inputs.indexOf(document.activeElement);
    if (i === -1) return;
    e.preventDefault();
    if (i < inputs.length - 1) inputs[i + 1].focus(); else savePlayer();
  });

  // Pause automatically if the app is sent to the background mid-turn.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') pauseTurn();
    else if (S && S.phase !== 'teams') keepAwake();
  });

  // Android hardware back button.
  var AppPlugin = plugin('App');
  if (AppPlugin) {
    AppPlugin.addListener('backButton', function () {
      if (!$('overlay-confirm').classList.contains('hidden')) return actions['confirm-cancel']();
      if (!$('overlay-menu').classList.contains('hidden')) return overlay('overlay-menu', false);
      if (!$('overlay-pause').classList.contains('hidden')) return;
      switch (current) {
        case 'home': return AppPlugin.exitApp();
        case 'rules': case 'teams': return actions['back-home']();
        case 'players': return renderTeams();
        case 'add': return actions['cancel-add']();
        case 'turn': return pauseTurn();
        case 'scores': if (scoresReturn && $('scores-foot').querySelector('[data-action="scores-back"]')) return actions['scores-back']();
          return;
        default: return overlay('overlay-menu', true);
      }
    });
  }

  // Expose for automated testing only.
  window.__fishbowl = { state: function () { return S; } };

  renderHome();
})();
